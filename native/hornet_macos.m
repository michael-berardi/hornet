/* SPDX-License-Identifier: Apache-2.0
 * Hornet native macOS host on Bezel:
 *   - macOS Keychain custody + Buzz Desktop migration + native export confirmation
 *   - BIP-340 Schnorr signing/verification & NIP-44 v2 encryption/decryption
 *   - NSURLSession WebSocket relay pool & HTTPS/NIP-11/NIP-98 client (TLS 1.2+/1.3)
 *   - Blossom media upload (X-SHA-256) & strict same-origin SHA-256-verified LRU cache
 *   - Native Dock unread badge, UNUserNotificationCenter, hornet:// & buzz:// deep links
 *   - Clipboard image I/O, quarantined Downloads + Reveal in Finder, Keep-Awake, Update check
 *   - Buzz v1 plugin URL & folder import
 *   - Allowlisted local CLI Agent discovery & fork-safe interactive PTY terminal
 */

#import <Cocoa/Cocoa.h>
#import <Foundation/Foundation.h>
#import <Security/Security.h>
#import <UserNotifications/UserNotifications.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <IOKit/pwr_mgt/IOPMLib.h>
#import <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <sqlite3.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>
#include <util.h>

#include "bezel_platform.h"
#include "hornet_crypto.h"

static NSString *const kHornetKeychainService = @"com.paretocybernetics.hornet";
static NSString *const kHornetKeychainAccount = @"human";
static NSString *const kBuzzKeychainService = @"xyz.block.buzz.desktop.identity";
static NSString *const kBuzzKeychainAccount = @"human";
static const uint64_t kMediaCacheMaxBytes = 256ULL * 1024ULL * 1024ULL;
static const NSUInteger kMaxUploadBytes = 50U * 1024U * 1024U;

static NSString *hornet_app_version(void) {
    NSString *v = [[NSBundle mainBundle] objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
    return ([v isKindOfClass:[NSString class]] && v.length > 0) ? v : @"0.2.3";
}

static NSString *infer_mime_for_path(NSString *path) {
    NSString *ext = [path pathExtension].lowercaseString;
    if (ext.length > 0) {
        UTType *ut = [UTType typeWithFilenameExtension:ext];
        if (ut.preferredMIMEType.length > 0) return ut.preferredMIMEType;
    }
    return @"application/octet-stream";
}

/* ---- Global native state (protected by gStateLock) ---- */
static NSLock *gStateLock = nil;
static BOOL gHasKey = NO;
static uint8_t gSecretKey[32];
static uint8_t gPublicKey[32];

static NSURLSession *gSession = nil;
static NSMutableDictionary<NSString *, NSURLSessionWebSocketTask *> *gSockets = nil;
static NSMutableArray<NSString *> *gPendingDeepLinks = nil;
static IOPMAssertionID gKeepAwakeAssertion = 0;
static BOOL gKeepAwakeActive = NO;

typedef struct {
    int master_fd;
    pid_t pid;
    BOOL closed;
} HornetPtySession;

static NSMutableDictionary<NSString *, NSValue *> *gPtySessions = nil;

/* ---- JSON helpers ---- */
static char *bezel_dup_str(const char *s) {
    if (!s) return NULL;
    size_t n = strlen(s);
    char *out = (char *)bezel_alloc(n + 1);
    if (!out) return NULL;
    memcpy(out, s, n + 1);
    return out;
}

static char *bezel_json_from_obj(id obj) {
    if (!obj) return bezel_dup_str("null");
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!data || err) {
        return bezel_ipc_error("failed to serialize JSON response");
    }
    char *out = (char *)bezel_alloc(data.length + 1);
    if (!out) return NULL;
    memcpy(out, data.bytes, data.length);
    out[data.length] = '\0';
    return out;
}

static NSString *json_string_from_obj(id obj) {
    if (!obj) return @"null";
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:nil];
    if (!data) return @"{}";
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"{}";
}

static NSDictionary *parse_payload(const char *payload_json) {
    if (!payload_json || payload_json[0] == '\0') return @{};
    NSData *data = [NSData dataWithBytes:payload_json length:strlen(payload_json)];
    id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [obj isKindOfClass:[NSDictionary class]] ? (NSDictionary *)obj : @{};
}

static void resolve_obj(uint64_t ticket, id obj) {
    NSString *json = json_string_from_obj(obj);
    bezel_ipc_resolve(ticket, json.UTF8String);
}

static void emit_obj(NSString *eventName, id obj) {
    NSString *json = json_string_from_obj(obj);
    bezel_emit_event(eventName.UTF8String, json.UTF8String);
}

/* ---- Strict validation & permission helpers ---- */
static BOOL is_valid_sha256_hex(NSString *s) {
    if (![s isKindOfClass:[NSString class]] || s.length != 64) return NO;
    for (NSUInteger i = 0; i < 64; i++) {
        unichar c = [s characterAtIndex:i];
        BOOL ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
        if (!ok) return NO;
    }
    return YES;
}

static void enforce_private_dir_perms(NSString *dir) {
    if (dir.length > 0) chmod(dir.UTF8String, 0700);
}

static void enforce_private_file_perms(NSString *path) {
    if (path.length > 0) chmod(path.UTF8String, 0600);
}

void hornet_tighten_perms(void) {
    @autoreleasepool {
        NSString *support = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Hornet"];
        NSString *plugins = [support stringByAppendingPathComponent:@"plugins"];
        enforce_private_dir_perms(support);
        enforce_private_dir_perms(plugins);
        enforce_private_file_perms([support stringByAppendingPathComponent:@"state.json"]);
        enforce_private_file_perms([plugins stringByAppendingPathComponent:@"registry.json"]);
        NSArray<NSString *> *pfiles = [[NSFileManager defaultManager] contentsOfDirectoryAtPath:plugins error:nil];
        for (NSString *pf in pfiles) {
            enforce_private_file_perms([plugins stringByAppendingPathComponent:pf]);
        }
    }
}

static void tighten_hornet_permissions(void) {
    hornet_tighten_perms();
}


/* ---- URL & directory helpers ---- */
static NSString *hornet_support_dir(void) {
    NSString *dir = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Application Support/Hornet"];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir
                              withIntermediateDirectories:YES
                                               attributes:@{NSFilePosixPermissions: @0700}
                                                    error:nil];
    enforce_private_dir_perms(dir);
    return dir;
}

static NSString *hornet_media_cache_dir(void) {
    NSString *dir = [NSHomeDirectory() stringByAppendingPathComponent:@"Library/Caches/com.paretocybernetics.hornet/media"];
    [[NSFileManager defaultManager] createDirectoryAtPath:dir
                              withIntermediateDirectories:YES
                                               attributes:@{NSFilePosixPermissions: @0700}
                                                    error:nil];
    enforce_private_dir_perms(dir);
    return dir;
}

static NSString *origin_of_url(NSString *raw) {
    if (![raw isKindOfClass:[NSString class]] || raw.length == 0) return nil;
    NSString *s = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if ([s hasPrefix:@"wss://"]) s = [@"https://" stringByAppendingString:[s substringFromIndex:6]];
    else if ([s hasPrefix:@"ws://"]) s = [@"http://" stringByAppendingString:[s substringFromIndex:5]];
    NSURLComponents *comp = [NSURLComponents componentsWithString:s];
    if (!comp || !comp.scheme || !comp.host) return nil;
    NSString *scheme = comp.scheme.lowercaseString;
    if (![scheme isEqualToString:@"https"] && ![scheme isEqualToString:@"http"]) return nil;
    NSString *host = comp.host.lowercaseString;
    if (comp.port) {
        int p = comp.port.intValue;
        if (!((p == 443 && [scheme isEqualToString:@"https"]) || (p == 80 && [scheme isEqualToString:@"http"]))) {
            return [NSString stringWithFormat:@"%@://%@:%d", scheme, host, p];
        }
    }
    return [NSString stringWithFormat:@"%@://%@", scheme, host];
}

static BOOL is_same_relay_origin(NSString *targetUrl, NSString *relayHttpUrl) {
    NSString *a = origin_of_url(targetUrl);
    NSString *b = origin_of_url(relayHttpUrl);
    return (a != nil && b != nil && [a isEqualToString:b]);
}

static BOOL is_allowed_network_url(NSString *urlStr) {
    NSURL *u = [NSURL URLWithString:urlStr];
    if (!u || !u.scheme || !u.host) return NO;
    NSString *scheme = u.scheme.lowercaseString;
    if ([scheme isEqualToString:@"https"] || [scheme isEqualToString:@"wss"]) return YES;
    NSString *host = u.host.lowercaseString;
    if (([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"ws"]) &&
        ([host isEqualToString:@"127.0.0.1"] || [host isEqualToString:@"localhost"] || [host isEqualToString:@"::1"])) {
        return YES;
    }
    return NO;
}

static NSString *sha256_prefix16(NSString *input) {
    NSData *d = [input dataUsingEncoding:NSUTF8StringEncoding] ?: [NSData data];
    uint8_t digest[32];
    hornet_sha256((const uint8_t *)d.bytes, d.length, digest);
    char hex[65];
    hornet_hex_encode(digest, 32, hex);
    hex[16] = '\0';
    return [NSString stringWithUTF8String:hex];
}

/* ---- Keychain helpers ---- */
static BOOL keychain_read_bytes(NSString *service, NSString *account, NSData **outData, OSStatus *outStatus) {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: service,
        (__bridge id)kSecAttrAccount: account,
        (__bridge id)kSecReturnData: @YES,
        (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
    };
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (outStatus) *outStatus = status;
    if (status != errSecSuccess || !result) return NO;
    NSData *data = (__bridge_transfer NSData *)result;
    if (outData) *outData = data;
    return YES;
}

static BOOL keychain_exists(NSString *service, NSString *account) {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: service,
        (__bridge id)kSecAttrAccount: account,
        (__bridge id)kSecReturnAttributes: @YES,
        (__bridge id)kSecMatchLimit: (__bridge id)kSecMatchLimitOne,
    };
    CFTypeRef result = NULL;
    OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
    if (result) CFRelease(result);
    return (status == errSecSuccess);
}

static BOOL keychain_write_secret(const uint8_t sk[32]) {
    char hex[65];
    hornet_hex_encode(sk, 32, hex);
    NSData *val = [NSData dataWithBytes:hex length:64];
    hornet_wipe(hex, sizeof(hex));

    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kHornetKeychainService,
        (__bridge id)kSecAttrAccount: kHornetKeychainAccount,
    };
    SecItemDelete((__bridge CFDictionaryRef)query);

    NSDictionary *add = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kHornetKeychainService,
        (__bridge id)kSecAttrAccount: kHornetKeychainAccount,
        (__bridge id)kSecValueData: val,
        (__bridge id)kSecAttrAccessible: (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    };
    OSStatus st = SecItemAdd((__bridge CFDictionaryRef)add, NULL);
    return (st == errSecSuccess);
}

static void keychain_delete_secret(void) {
    NSDictionary *query = @{
        (__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
        (__bridge id)kSecAttrService: kHornetKeychainService,
        (__bridge id)kSecAttrAccount: kHornetKeychainAccount,
    };
    SecItemDelete((__bridge CFDictionaryRef)query);
}

static BOOL decode_secret_string(NSString *raw, uint8_t sk_out[32]) {
    if (![raw isKindOfClass:[NSString class]]) return NO;
    NSString *s = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if (s.length == 64 && hornet_hex_decode(s.UTF8String, sk_out, 32) == 0) {
        uint8_t pk[32];
        if (hornet_secp256k1_pubkey(sk_out, pk) == 0) return YES;
    }
    if ([s.lowercaseString hasPrefix:@"nsec1"]) {
        char hrp[16];
        if (hornet_bech32_decode32(s.UTF8String, hrp, sizeof(hrp), sk_out) == 0 &&
            strcmp(hrp, "nsec") == 0) {
            uint8_t pk[32];
            if (hornet_secp256k1_pubkey(sk_out, pk) == 0) return YES;
        }
    }
    return NO;
}

static BOOL decode_secret_data(NSData *data, uint8_t sk_out[32]) {
    if (!data || data.length == 0) return NO;
    if (data.length == 32) {
        memcpy(sk_out, data.bytes, 32);
        uint8_t pk[32];
        if (hornet_secp256k1_pubkey(sk_out, pk) == 0) return YES;
    }
    NSString *text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (!text) return NO;
    if (decode_secret_string(text, sk_out)) return YES;
    id obj = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if ([obj isKindOfClass:[NSDictionary class]]) {
        NSDictionary *d = (NSDictionary *)obj;
        NSArray *keys = @[@"nsec", @"secret", @"secretKey", @"privateKey", @"private_key", @"key", @"sk"];
        for (NSString *k in keys) {
            id v = d[k];
            if ([v isKindOfClass:[NSString class]] && decode_secret_string((NSString *)v, sk_out)) {
                return YES;
            }
        }
    }
    return NO;
}

static BOOL load_hornet_key_locked(void) {
    if (gHasKey) return YES;
    NSData *data = nil;
    OSStatus st = errSecItemNotFound;
    if (!keychain_read_bytes(kHornetKeychainService, kHornetKeychainAccount, &data, &st)) {
        return NO;
    }
    uint8_t sk[32];
    if (!decode_secret_data(data, sk)) {
        hornet_wipe(sk, sizeof(sk));
        return NO;
    }
    uint8_t pk[32];
    if (hornet_secp256k1_pubkey(sk, pk) != 0) {
        hornet_wipe(sk, sizeof(sk));
        return NO;
    }
    memcpy(gSecretKey, sk, 32);
    memcpy(gPublicKey, pk, 32);
    hornet_wipe(sk, sizeof(sk));
    gHasKey = YES;
    return YES;
}

static NSDictionary *current_identity_dict_locked(void) {
    char pk_hex[65];
    hornet_hex_encode(gPublicKey, 32, pk_hex);
    char npub[96];
    hornet_bech32_encode32("npub", gPublicKey, npub, sizeof(npub));
    return @{
        @"pubkey": [NSString stringWithUTF8String:pk_hex],
        @"npub": [NSString stringWithUTF8String:npub],
    };
}

/* ---- Canonical Nostr event JSON serialization (NIP-01) ---- */
static void append_json_escaped(NSMutableString *out, NSString *s) {
    [out appendString:@"\""];
    NSUInteger len = s.length;
    for (NSUInteger i = 0; i < len; i++) {
        unichar c = [s characterAtIndex:i];
        switch (c) {
            case '"':  [out appendString:@"\\\""]; break;
            case '\\': [out appendString:@"\\\\"]; break;
            case '\b': [out appendString:@"\\b"]; break;
            case '\f': [out appendString:@"\\f"]; break;
            case '\n': [out appendString:@"\\n"]; break;
            case '\r': [out appendString:@"\\r"]; break;
            case '\t': [out appendString:@"\\t"]; break;
            default:
                if (c < 0x20) {
                    [out appendFormat:@"\\u%04x", (unsigned)c];
                } else {
                    [out appendFormat:@"%C", c];
                }
                break;
        }
    }
    [out appendString:@"\""];
}

static NSString *canonical_nostr_serialized(NSString *pubkeyHex, int64_t createdAt, int64_t kind, NSArray *tags, NSString *content) {
    NSMutableString *out = [NSMutableString stringWithCapacity:256 + content.length];
    [out appendString:@"[0,"];
    append_json_escaped(out, pubkeyHex);
    [out appendFormat:@",%lld,%lld,[", (long long)createdAt, (long long)kind];
    for (NSUInteger i = 0; i < tags.count; i++) {
        if (i > 0) [out appendString:@","];
        [out appendString:@"["];
        id row = tags[i];
        if ([row isKindOfClass:[NSArray class]]) {
            NSArray *arr = (NSArray *)row;
            for (NSUInteger j = 0; j < arr.count; j++) {
                if (j > 0) [out appendString:@","];
                NSString *cell = [arr[j] isKindOfClass:[NSString class]] ? arr[j] : [arr[j] description];
                append_json_escaped(out, cell ?: @"");
            }
        }
        [out appendString:@"]"];
    }
    [out appendString:@"],"];
    append_json_escaped(out, content ?: @"");
    [out appendString:@"]"];
    return out;
}

static NSDictionary *sign_nostr_event_internal(int64_t kind, int64_t createdAt, NSArray *tags, NSString *content, NSError **outError) {
    uint8_t sk[32], pk[32];
    [gStateLock lock];
    BOOL ok = load_hornet_key_locked();
    if (ok) {
        memcpy(sk, gSecretKey, 32);
        memcpy(pk, gPublicKey, 32);
    }
    [gStateLock unlock];

    if (!ok) {
        if (outError) *outError = [NSError errorWithDomain:@"Hornet" code:1 userInfo:@{NSLocalizedDescriptionKey: @"No identity configured"}];
        return nil;
    }

    char pk_hex[65];
    hornet_hex_encode(pk, 32, pk_hex);
    NSString *pkStr = [NSString stringWithUTF8String:pk_hex];

    int64_t ts = createdAt > 0 ? createdAt : (int64_t)[[NSDate date] timeIntervalSince1970];
    NSArray *safeTags = [tags isKindOfClass:[NSArray class]] ? tags : @[];
    NSString *safeContent = [content isKindOfClass:[NSString class]] ? content : @"";

    NSString *canonical = canonical_nostr_serialized(pkStr, ts, kind, safeTags, safeContent);
    NSData *utf8 = [canonical dataUsingEncoding:NSUTF8StringEncoding];
    uint8_t idBytes[32];
    hornet_sha256((const uint8_t *)utf8.bytes, utf8.length, idBytes);

    uint8_t aux[32];
    if (hornet_random_bytes(aux, 32) != 0) {
        hornet_wipe(sk, sizeof(sk));
        if (outError) *outError = [NSError errorWithDomain:@"Hornet" code:2 userInfo:@{NSLocalizedDescriptionKey: @"CSPRNG failure"}];
        return nil;
    }

    uint8_t sig[64];
    int rc = hornet_bip340_sign(sk, idBytes, aux, sig);
    hornet_wipe(sk, sizeof(sk));
    hornet_wipe(aux, sizeof(aux));
    if (rc != 0) {
        if (outError) *outError = [NSError errorWithDomain:@"Hornet" code:3 userInfo:@{NSLocalizedDescriptionKey: @"BIP-340 sign failed"}];
        return nil;
    }

    char idHex[65], sigHex[129];
    hornet_hex_encode(idBytes, 32, idHex);
    hornet_hex_encode(sig, 64, sigHex);

    return @{
        @"id": [NSString stringWithUTF8String:idHex],
        @"pubkey": pkStr,
        @"created_at": @(ts),
        @"kind": @(kind),
        @"tags": safeTags,
        @"content": safeContent,
        @"sig": [NSString stringWithUTF8String:sigHex],
    };
}

static NSString *build_nip98_auth(NSString *url, NSString *method, NSString *body, NSError **outError) {
    uint8_t nonceBytes[16];
    hornet_random_bytes(nonceBytes, 16);
    char nonceHex[33];
    hornet_hex_encode(nonceBytes, 16, nonceHex);

    NSMutableArray *tags = [NSMutableArray arrayWithObjects:
        @[@"u", url ?: @""],
        @[@"method", (method ?: @"GET").uppercaseString],
        @[@"nonce", [NSString stringWithUTF8String:nonceHex]],
        nil];
    if (body && body.length > 0) {
        NSData *b = [body dataUsingEncoding:NSUTF8StringEncoding];
        uint8_t digest[32];
        hornet_sha256((const uint8_t *)b.bytes, b.length, digest);
        char hex[65];
        hornet_hex_encode(digest, 32, hex);
        [tags addObject:@[@"payload", [NSString stringWithUTF8String:hex]]];
    }

    NSDictionary *ev = sign_nostr_event_internal(27235, 0, tags, @"", outError);
    if (!ev) return nil;
    NSData *json = [NSJSONSerialization dataWithJSONObject:ev options:0 error:outError];
    if (!json) return nil;
    return [@"Nostr " stringByAppendingString:[json base64EncodedStringWithOptions:0]];
}

static NSString *build_blossom_auth(NSString *verb, NSString *sha256Hex, NSString *content, NSError **outError) {
    int64_t now = (int64_t)[[NSDate date] timeIntervalSince1970];
    NSArray *tags = @[
        @[@"t", verb ?: @"get"],
        @[@"x", (sha256Hex ?: @"").lowercaseString],
        @[@"expiration", [NSString stringWithFormat:@"%lld", (long long)(now + 300)]],
    ];
    NSDictionary *ev = sign_nostr_event_internal(24242, now, tags, content ?: @"Blossom auth", outError);
    if (!ev) return nil;
    NSData *json = [NSJSONSerialization dataWithJSONObject:ev options:0 error:outError];
    if (!json) return nil;
    return [@"Nostr " stringByAppendingString:[json base64EncodedStringWithOptions:0]];
}

/* ---- Bounded LRU media cache ---- */
static void enforce_media_cache_limit(void) {
    NSString *dir = hornet_media_cache_dir();
    NSFileManager *fm = [NSFileManager defaultManager];
    NSArray<NSString *> *names = [fm contentsOfDirectoryAtPath:dir error:nil];
    if (!names) return;
    NSMutableArray<NSDictionary *> *entries = [NSMutableArray array];
    uint64_t total = 0;
    for (NSString *name in names) {
        if ([name hasPrefix:@"."]) continue;
        NSString *p = [dir stringByAppendingPathComponent:name];
        NSDictionary *attrs = [fm attributesOfItemAtPath:p error:nil];
        if (!attrs) continue;
        uint64_t sz = [attrs[NSFileSize] unsignedLongLongValue];
        NSDate *mod = attrs[NSFileModificationDate] ?: [NSDate distantPast];
        total += sz;
        [entries addObject:@{@"path": p, @"size": @(sz), @"date": mod}];
    }
    if (total <= kMediaCacheMaxBytes) return;
    [entries sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
        return [a[@"date"] compare:b[@"date"]];
    }];
    for (NSDictionary *e in entries) {
        if (total <= (kMediaCacheMaxBytes * 3) / 4) break;
        [fm removeItemAtPath:e[@"path"] error:nil];
        total -= [e[@"size"] unsignedLongLongValue];
    }
}

/* ---- Deep link AppleEvent, Notification, WebSocket & Redirect delegate ---- */
@interface HornetSystemDelegate : NSObject <UNUserNotificationCenterDelegate, NSURLSessionWebSocketDelegate, NSURLSessionTaskDelegate>
@end

@implementation HornetSystemDelegate
- (void)handleGetURLEvent:(NSAppleEventDescriptor *)event withReplyEvent:(NSAppleEventDescriptor *)reply {
    (void)reply;
    NSString *url = [[event paramDescriptorForKeyword:keyDirectObject] stringValue];
    if (!url || url.length == 0) return;
    if (![url.lowercaseString hasPrefix:@"hornet://"] && ![url.lowercaseString hasPrefix:@"buzz://"]) return;
    [gStateLock lock];
    [gPendingDeepLinks addObject:url];
    [gStateLock unlock];
    emit_obj(@"hornet:deep-link", @{@"url": url});
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))completionHandler {
    (void)center; (void)notification;
    completionHandler(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionSound);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    (void)center;
    NSDictionary *info = response.notification.request.content.userInfo ?: @{};
    NSString *commId = [info[@"communityId"] isKindOfClass:[NSString class]] ? info[@"communityId"] : @"";
    NSString *chanId = [info[@"channelId"] isKindOfClass:[NSString class]] ? info[@"channelId"] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp activateIgnoringOtherApps:YES];
    });
    emit_obj(@"hornet:notification-click", @{@"communityId": commId, @"channelId": chanId});
    completionHandler();
}

- (void)URLSession:(NSURLSession *)session
     webSocketTask:(NSURLSessionWebSocketTask *)webSocketTask
didOpenWithProtocol:(NSString *)protocol {
    (void)session; (void)protocol;
    NSString *sockId = webSocketTask.taskDescription;
    if (sockId.length > 0) {
        emit_obj(@"hornet:relay:open", @{@"id": sockId, @"url": webSocketTask.currentRequest.URL.absoluteString ?: @""});
    }
}

- (void)URLSession:(NSURLSession *)session
     webSocketTask:(NSURLSessionWebSocketTask *)webSocketTask
  didCloseWithCode:(NSURLSessionWebSocketCloseCode)closeCode
            reason:(NSData *)reason {
    (void)session;
    NSString *sockId = webSocketTask.taskDescription;
    if (sockId.length > 0) {
        [gStateLock lock];
        if (gSockets[sockId] == webSocketTask) [gSockets removeObjectForKey:sockId];
        [gStateLock unlock];
        NSString *r = reason ? ([[NSString alloc] initWithData:reason encoding:NSUTF8StringEncoding] ?: @"") : @"";
        emit_obj(@"hornet:relay:close", @{@"id": sockId, @"code": @(closeCode), @"reason": r});
    }
}

/* Block cross-origin redirects on Blossom media tasks so off-origin targets cannot be fetched or cached. */
- (void)URLSession:(NSURLSession *)session
              task:(NSURLSessionTask *)task
willPerformHTTPRedirection:(NSHTTPURLResponse *)response
        newRequest:(NSURLRequest *)request
 completionHandler:(void (^)(NSURLRequest * _Nullable))completionHandler {
    (void)session; (void)response;
    NSString *desc = task.taskDescription;
    if ([desc hasPrefix:@"blossom-origin:"]) {
        NSString *allowed = [desc substringFromIndex:[@"blossom-origin:" length]];
        NSString *nextOrigin = origin_of_url(request.URL.absoluteString);
        if (!nextOrigin || ![nextOrigin isEqualToString:allowed]) {
            completionHandler(nil);
            return;
        }
    }
    completionHandler(request);
}
@end

static HornetSystemDelegate *gSysDelegate = nil;

/* ---- WebSocket receive loop ---- */
static void start_ws_receive_loop(NSString *socketId, NSURLSessionWebSocketTask *task) {
    [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
        if (error) {
            [gStateLock lock];
            BOOL stillCurrent = (gSockets[socketId] == task);
            if (stillCurrent) [gSockets removeObjectForKey:socketId];
            [gStateLock unlock];
            if (stillCurrent) {
                emit_obj(@"hornet:relay:error", @{
                    @"id": socketId,
                    @"error": error.localizedDescription ?: @"WebSocket error",
                });
                emit_obj(@"hornet:relay:close", @{
                    @"id": socketId,
                    @"code": @(task.closeCode),
                    @"reason": error.localizedDescription ?: @"",
                });
            }
            return;
        }
        if (message.type == NSURLSessionWebSocketMessageTypeString && message.string) {
            emit_obj(@"hornet:relay:message", @{
                @"id": socketId,
                @"data": message.string,
            });
        } else if (message.type == NSURLSessionWebSocketMessageTypeData && message.data) {
            NSString *txt = [[NSString alloc] initWithData:message.data encoding:NSUTF8StringEncoding];
            if (txt) {
                emit_obj(@"hornet:relay:message", @{@"id": socketId, @"data": txt});
            }
        }
        start_ws_receive_loop(socketId, task);
    }];
}

static NSString *normalize_buzz_relay_url_key(NSString *raw) {
    NSString *s = [raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    while ([s hasSuffix:@"/"]) {
        s = [s substringToIndex:s.length - 1];
    }
    NSString *lower = [s lowercaseString];
    if ([lower hasPrefix:@"https://"]) {
        return [@"wss://" stringByAppendingString:[lower substringFromIndex:8]];
    }
    if ([lower hasPrefix:@"http://"]) {
        return [@"ws://" stringByAppendingString:[lower substringFromIndex:7]];
    }
    if (![lower hasPrefix:@"wss://"] && ![lower hasPrefix:@"ws://"] && lower.length > 0) {
        return [@"wss://" stringByAppendingString:lower];
    }
    return lower;
}

static id parse_localstorage_json_blob(const void *bytes, int len) {
    if (!bytes || len <= 0) return nil;
    NSData *raw = [NSData dataWithBytes:bytes length:(NSUInteger)len];

    /* 1. Try direct UTF-8 JSON */
    id obj = [NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];
    if ([obj isKindOfClass:[NSDictionary class]]) {
        return obj;
    }

    /* 2. WebKit LocalStorage stores ItemTable values as UTF-16LE blobs */
    if (len >= 2 && (len % 2) == 0) {
        NSString *u16 = [[NSString alloc] initWithData:raw encoding:NSUTF16LittleEndianStringEncoding];
        if (u16.length > 0) {
            NSData *utf8 = [u16 dataUsingEncoding:NSUTF8StringEncoding];
            if (utf8) {
                id obj16 = [NSJSONSerialization JSONObjectWithData:utf8 options:0 error:nil];
                if ([obj16 isKindOfClass:[NSDictionary class]]) {
                    return obj16;
                }
            }
        }
    }

    /* 3. Fallback UTF-16 (with BOM / native endian) */
    NSString *u16Any = [[NSString alloc] initWithData:raw encoding:NSUTF16StringEncoding];
    if (u16Any.length > 0) {
        NSData *utf8 = [u16Any dataUsingEncoding:NSUTF8StringEncoding];
        if (utf8) {
            id objAny = [NSJSONSerialization JSONObjectWithData:utf8 options:0 error:nil];
            if ([objAny isKindOfClass:[NSDictionary class]]) {
                return objAny;
            }
        }
    }

    return nil;
}

static void load_buzz_desktop_localstorage(
    NSString *pubkeyHex,
    NSMutableArray<NSDictionary *> *outCommunities,
    NSMutableDictionary<NSString *, NSString *> *outProfile,
    NSString * __autoreleasing *outSelected
) {
    if (!pubkeyHex || pubkeyHex.length == 0) return;
    NSString *baseDir = [NSHomeDirectory() stringByAppendingPathComponent:
        @"Library/WebKit/xyz.block.buzz.desktop/WebsiteData/Default"];
    NSFileManager *fm = [NSFileManager defaultManager];
    BOOL isDir = NO;
    if (![fm fileExistsAtPath:baseDir isDirectory:&isDir] || !isDir) return;

    NSString *targetKey = [NSString stringWithFormat:@"buzz-client.v1:%@", [pubkeyHex lowercaseString]];
    NSMutableSet<NSString *> *seenUrls = [NSMutableSet set];
    NSDirectoryEnumerator<NSString *> *en = [fm enumeratorAtPath:baseDir];
    NSString *rel = nil;

    while ((rel = [en nextObject]) != nil) {
        if (![rel hasSuffix:@"LocalStorage/localstorage.sqlite3"] &&
            ![rel isEqualToString:@"localstorage.sqlite3"]) {
            continue;
        }
        NSString *dbPath = [baseDir stringByAppendingPathComponent:rel];
        sqlite3 *db = NULL;
        if (sqlite3_open_v2(dbPath.UTF8String, &db, SQLITE_OPEN_READONLY, NULL) != SQLITE_OK) {
            if (db) {
                sqlite3_close(db);
                db = NULL;
            }
            NSString *uri = [NSString stringWithFormat:@"file:%@?immutable=1",
                [dbPath stringByAddingPercentEncodingWithAllowedCharacters:[NSCharacterSet URLPathAllowedCharacterSet]]];
            if (sqlite3_open_v2(uri.UTF8String, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, NULL) != SQLITE_OK) {
                if (db) sqlite3_close(db);
                continue;
            }
        }

        sqlite3_stmt *stmt = NULL;
        const char *sql = "SELECT value FROM ItemTable WHERE key = ? LIMIT 1";
        if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK) {
            sqlite3_bind_text(stmt, 1, targetKey.UTF8String, -1, SQLITE_TRANSIENT);
            if (sqlite3_step(stmt) == SQLITE_ROW) {
                const void *blob = sqlite3_column_blob(stmt, 0);
                int blobLen = sqlite3_column_bytes(stmt, 0);
                id parsed = parse_localstorage_json_blob(blob, blobLen);
                if ([parsed isKindOfClass:[NSDictionary class]]) {
                    NSDictionary *dict = (NSDictionary *)parsed;

                    id memberships = dict[@"memberships"];
                    if ([memberships isKindOfClass:[NSArray class]]) {
                        for (id item in (NSArray *)memberships) {
                            NSString *urlStr = nil;
                            NSString *nameStr = nil;
                            if ([item isKindOfClass:[NSString class]]) {
                                urlStr = [(NSString *)item stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                            } else if ([item isKindOfClass:[NSDictionary class]]) {
                                NSDictionary *m = (NSDictionary *)item;
                                id rawUrl = [m[@"id"] isKindOfClass:[NSString class]] ? m[@"id"] :
                                            ([m[@"url"] isKindOfClass:[NSString class]] ? m[@"url"] :
                                            ([m[@"relayUrl"] isKindOfClass:[NSString class]] ? m[@"relayUrl"] : nil));
                                if (rawUrl) {
                                    urlStr = [(NSString *)rawUrl stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                                }
                                if ([m[@"name"] isKindOfClass:[NSString class]]) {
                                    nameStr = [(NSString *)m[@"name"] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                                }
                            }
                            if (urlStr.length > 0) {
                                NSString *normKey = normalize_buzz_relay_url_key(urlStr);
                                if (normKey.length > 0 && ![seenUrls containsObject:normKey]) {
                                    [seenUrls addObject:normKey];
                                    NSMutableDictionary *entry = [NSMutableDictionary dictionary];
                                    entry[@"url"] = urlStr;
                                    if (nameStr.length > 0) entry[@"name"] = nameStr;
                                    [outCommunities addObject:entry];
                                }
                            }
                        }
                    }

                    if ([dict[@"selected"] isKindOfClass:[NSString class]]) {
                        NSString *sel = [(NSString *)dict[@"selected"] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                        if (sel.length > 0) {
                            if (outSelected) *outSelected = sel;
                            NSString *normSel = normalize_buzz_relay_url_key(sel);
                            if (normSel.length > 0 && ![seenUrls containsObject:normSel]) {
                                [seenUrls addObject:normSel];
                                [outCommunities addObject:@{@"url": sel}];
                            }
                        }
                    }

                    if ([dict[@"profile"] isKindOfClass:[NSDictionary class]]) {
                        NSDictionary *prof = (NSDictionary *)dict[@"profile"];
                        for (NSString *field in @[@"name", @"display_name", @"picture", @"about"]) {
                            id v = prof[field];
                            if ([v isKindOfClass:[NSString class]]) {
                                NSString *trimmed = [(NSString *)v stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
                                if (trimmed.length > 0 && !outProfile[field]) {
                                    outProfile[field] = trimmed;
                                }
                            }
                        }
                    }
                }
            }
            sqlite3_finalize(stmt);
        }
        sqlite3_close(db);

        if (outCommunities.count > 0 || outProfile.count > 0) {
            break;
        }
    }
}

/* ---- Command handlers ---- */
static char *handle_identity(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"restore"]) {
        [gStateLock lock];
        BOOL has = load_hornet_key_locked();
        NSDictionary *res = nil;
        BOOL hasBuzz = keychain_exists(kBuzzKeychainService, kBuzzKeychainAccount);
        if (has) {
            NSMutableDictionary *d = [current_identity_dict_locked() mutableCopy];
            d[@"hasBuzzDesktopKey"] = @(hasBuzz);
            res = d;
        } else {
            res = @{
                @"pubkey": [NSNull null],
                @"npub": [NSNull null],
                @"hasBuzzDesktopKey": @(hasBuzz),
            };
        }
        [gStateLock unlock];
        return bezel_json_from_obj(res);
    }

    if ([action isEqualToString:@"create"]) {
        uint8_t sk[32], pk[32];
        int tries = 0;
        do {
            if (hornet_random_bytes(sk, 32) != 0) return bezel_ipc_error("CSPRNG failure");
            tries++;
        } while (hornet_secp256k1_pubkey(sk, pk) != 0 && tries < 16);
        if (tries >= 16) return bezel_ipc_error("failed to generate valid secp256k1 key");
        if (!keychain_write_secret(sk)) {
            hornet_wipe(sk, sizeof(sk));
            return bezel_ipc_error("failed to store identity in macOS Keychain");
        }
        [gStateLock lock];
        memcpy(gSecretKey, sk, 32);
        memcpy(gPublicKey, pk, 32);
        gHasKey = YES;
        NSDictionary *res = current_identity_dict_locked();
        [gStateLock unlock];
        hornet_wipe(sk, sizeof(sk));
        return bezel_json_from_obj(res);
    }

    if ([action isEqualToString:@"import"]) {
        NSString *secret = [req[@"secret"] isKindOfClass:[NSString class]] ? req[@"secret"] : @"";
        uint8_t sk[32], pk[32];
        if (!decode_secret_string(secret, sk) || hornet_secp256k1_pubkey(sk, pk) != 0) {
            hornet_wipe(sk, sizeof(sk));
            return bezel_ipc_error("invalid private key (expected nsec1... or 64-character hex)");
        }
        if (!keychain_write_secret(sk)) {
            hornet_wipe(sk, sizeof(sk));
            return bezel_ipc_error("failed to store imported identity in macOS Keychain");
        }
        [gStateLock lock];
        memcpy(gSecretKey, sk, 32);
        memcpy(gPublicKey, pk, 32);
        gHasKey = YES;
        NSDictionary *res = current_identity_dict_locked();
        [gStateLock unlock];
        hornet_wipe(sk, sizeof(sk));
        return bezel_json_from_obj(res);
    }

    if ([action isEqualToString:@"importBuzzDesktop"]) {
        NSData *buzzData = nil;
        OSStatus st = errSecItemNotFound;
        if (!keychain_read_bytes(kBuzzKeychainService, kBuzzKeychainAccount, &buzzData, &st)) {
            if (st == errSecAuthFailed || st == errSecUserCanceled) {
                return bezel_ipc_error("Keychain access to Buzz Desktop identity was denied; paste your nsec key instead");
            }
            return bezel_ipc_error("No Buzz Desktop identity found in Keychain; paste your nsec key instead");
        }
        uint8_t sk[32], pk[32];
        if (!decode_secret_data(buzzData, sk) || hornet_secp256k1_pubkey(sk, pk) != 0) {
            hornet_wipe(sk, sizeof(sk));
            return bezel_ipc_error("Could not decode Buzz Desktop identity format; paste your nsec key instead");
        }
        if (!keychain_write_secret(sk)) {
            hornet_wipe(sk, sizeof(sk));
            return bezel_ipc_error("failed to store imported identity in Hornet Keychain");
        }
        [gStateLock lock];
        memcpy(gSecretKey, sk, 32);
        memcpy(gPublicKey, pk, 32);
        gHasKey = YES;
        NSMutableDictionary *res = [current_identity_dict_locked() mutableCopy];
        [gStateLock unlock];
        hornet_wipe(sk, sizeof(sk));
        NSMutableArray<NSDictionary *> *legacyCommunities = [NSMutableArray array];
        NSMutableDictionary<NSString *, NSString *> *importedProfile = [NSMutableDictionary dictionary];
        NSString *selectedCommunity = nil;
        NSString *pubkeyHex = [res[@"pubkey"] isKindOfClass:[NSString class]] ? res[@"pubkey"] : @"";
        load_buzz_desktop_localstorage(pubkeyHex, legacyCommunities, importedProfile, &selectedCommunity);

        res[@"importedFromBuzz"] = @YES;
        res[@"importedPlugins"] = @[];
        res[@"legacyCommunities"] = legacyCommunities;
        if (importedProfile.count > 0) {
            res[@"importedProfile"] = importedProfile;
        }
        if (selectedCommunity.length > 0) {
            res[@"selectedCommunity"] = selectedCommunity;
        }
        return bezel_json_from_obj(res);
    }

    if ([action isEqualToString:@"export"]) {
        /* Require explicit native user confirmation before exporting private key in interactive desktop mode */
        BOOL interactive = ([NSApp activationPolicy] == NSApplicationActivationPolicyRegular);
        if (interactive) {
            __block NSModalResponse choice = NSAlertSecondButtonReturn;
            void (^ask)(void) = ^{
                NSAlert *alert = [NSAlert new];
                alert.alertStyle = NSAlertStyleWarning;
                alert.messageText = @"Export Private Key (nsec)?";
                alert.informativeText = @"Anyone with your nsec private key can sign messages and decrypt private records as your identity. Only export it to store in a trusted password manager.";
                [alert addButtonWithTitle:@"Export Key"];
                [alert addButtonWithTitle:@"Cancel"];
                choice = [alert runModal];
            };
            if ([NSThread isMainThread]) ask();
            else dispatch_sync(dispatch_get_main_queue(), ask);
            if (choice != NSAlertFirstButtonReturn) {
                return bezel_ipc_error("Private key export cancelled");
            }
        }
        [gStateLock lock];
        BOOL ok = load_hornet_key_locked();
        if (!ok) {
            [gStateLock unlock];
            return bezel_ipc_error("No identity configured");
        }
        char nsec[96];
        hornet_bech32_encode32("nsec", gSecretKey, nsec, sizeof(nsec));
        NSMutableDictionary *res = [current_identity_dict_locked() mutableCopy];
        [gStateLock unlock];
        res[@"nsec"] = [NSString stringWithUTF8String:nsec];
        hornet_wipe(nsec, sizeof(nsec));
        return bezel_json_from_obj(res);
    }

    if ([action isEqualToString:@"signOut"]) {
        [gStateLock lock];
        hornet_wipe(gSecretKey, sizeof(gSecretKey));
        hornet_wipe(gPublicKey, sizeof(gPublicKey));
        gHasKey = NO;
        [gStateLock unlock];
        keychain_delete_secret();
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"signEvent"]) {
        int64_t kind = [req[@"kind"] longLongValue];
        int64_t createdAt = [req[@"created_at"] longLongValue];
        NSArray *tags = [req[@"tags"] isKindOfClass:[NSArray class]] ? req[@"tags"] : @[];
        NSString *content = [req[@"content"] isKindOfClass:[NSString class]] ? req[@"content"] : @"";
        NSError *err = nil;
        NSDictionary *ev = sign_nostr_event_internal(kind, createdAt, tags, content, &err);
        if (!ev) return bezel_ipc_error(err.localizedDescription.UTF8String ?: "sign failed");
        return bezel_json_from_obj(ev);
    }

    if ([action isEqualToString:@"verifyEvent"]) {
        NSDictionary *ev = [req[@"event"] isKindOfClass:[NSDictionary class]] ? req[@"event"] : nil;
        if (!ev) return bezel_dup_str("{\"valid\":false}");
        NSString *evId = [ev[@"id"] isKindOfClass:[NSString class]] ? ev[@"id"] : @"";
        NSString *pubkey = [ev[@"pubkey"] isKindOfClass:[NSString class]] ? ev[@"pubkey"] : @"";
        NSString *sigHex = [ev[@"sig"] isKindOfClass:[NSString class]] ? ev[@"sig"] : @"";
        int64_t createdAt = [ev[@"created_at"] longLongValue];
        int64_t kind = [ev[@"kind"] longLongValue];
        NSArray *tags = [ev[@"tags"] isKindOfClass:[NSArray class]] ? ev[@"tags"] : @[];
        NSString *content = [ev[@"content"] isKindOfClass:[NSString class]] ? ev[@"content"] : @"";

        uint8_t pk[32], idBytes[32], sig[64], computedId[32];
        if (hornet_hex_decode(pubkey.UTF8String, pk, 32) != 0 ||
            hornet_hex_decode(evId.UTF8String, idBytes, 32) != 0 ||
            hornet_hex_decode(sigHex.UTF8String, sig, 64) != 0) {
            return bezel_dup_str("{\"valid\":false}");
        }
        NSString *canonical = canonical_nostr_serialized(pubkey.lowercaseString, createdAt, kind, tags, content);
        NSData *utf8 = [canonical dataUsingEncoding:NSUTF8StringEncoding];
        hornet_sha256((const uint8_t *)utf8.bytes, utf8.length, computedId);
        if (!hornet_ct_equal(idBytes, computedId, 32)) {
            return bezel_dup_str("{\"valid\":false}");
        }
        BOOL valid = (hornet_bip340_verify(pk, idBytes, sig) == 0);
        return bezel_dup_str(valid ? "{\"valid\":true}" : "{\"valid\":false}");
    }

    if ([action isEqualToString:@"nip44Encrypt"] || [action isEqualToString:@"nip44Decrypt"]) {
        uint8_t sk[32], targetPk[32];
        [gStateLock lock];
        BOOL ok = load_hornet_key_locked();
        if (ok) {
            memcpy(sk, gSecretKey, 32);
            memcpy(targetPk, gPublicKey, 32);
        }
        [gStateLock unlock];
        if (!ok) return bezel_ipc_error("No identity configured");

        NSString *peerHex = [req[@"pubkey"] isKindOfClass:[NSString class]] ? req[@"pubkey"] : @"";
        if (peerHex.length == 64) {
            if (hornet_hex_decode(peerHex.UTF8String, targetPk, 32) != 0) {
                hornet_wipe(sk, sizeof(sk));
                return bezel_ipc_error("invalid peer pubkey hex");
            }
        }
        uint8_t convKey[32];
        int rc = hornet_nip44_conversation_key(sk, targetPk, convKey);
        hornet_wipe(sk, sizeof(sk));
        if (rc != 0) return bezel_ipc_error("NIP-44 conversation key derivation failed");

        if ([action isEqualToString:@"nip44Encrypt"]) {
            NSString *pt = [req[@"plaintext"] isKindOfClass:[NSString class]] ? req[@"plaintext"] : @"";
            NSData *ptData = [pt dataUsingEncoding:NSUTF8StringEncoding];
            char *ct = hornet_nip44_encrypt(convKey, (const uint8_t *)ptData.bytes, ptData.length);
            hornet_wipe(convKey, sizeof(convKey));
            if (!ct) return bezel_ipc_error("NIP-44 encryption failed");
            NSString *ctStr = [NSString stringWithUTF8String:ct];
            free(ct);
            return bezel_json_from_obj(@{@"ciphertext": ctStr ?: @""});
        } else {
            NSString *ct = [req[@"ciphertext"] isKindOfClass:[NSString class]] ? req[@"ciphertext"] : @"";
            size_t outLen = 0;
            char *pt = hornet_nip44_decrypt(convKey, ct.UTF8String, &outLen);
            hornet_wipe(convKey, sizeof(convKey));
            if (!pt) return bezel_ipc_error("NIP-44 decryption failed");
            NSString *ptStr = [[NSString alloc] initWithBytes:pt length:outLen encoding:NSUTF8StringEncoding];
            hornet_wipe(pt, outLen);
            free(pt);
            if (!ptStr) return bezel_ipc_error("NIP-44 plaintext is not valid UTF-8");
            return bezel_json_from_obj(@{@"plaintext": ptStr});
        }
    }

    if ([action isEqualToString:@"nip98Header"]) {
        NSString *url = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        NSString *method = [req[@"method"] isKindOfClass:[NSString class]] ? req[@"method"] : @"GET";
        NSString *body = [req[@"body"] isKindOfClass:[NSString class]] ? req[@"body"] : nil;
        NSError *err = nil;
        NSString *auth = build_nip98_auth(url, method, body, &err);
        if (!auth) return bezel_ipc_error(err.localizedDescription.UTF8String ?: "NIP-98 auth failed");
        return bezel_json_from_obj(@{@"authorization": auth});
    }

    if ([action isEqualToString:@"blossomAuth"]) {
        NSString *verb = [req[@"verb"] isKindOfClass:[NSString class]] ? req[@"verb"] : @"get";
        NSString *sha = [req[@"sha256"] isKindOfClass:[NSString class]] ? ((NSString *)req[@"sha256"]).lowercaseString : @"";
        if (!is_valid_sha256_hex(sha)) return bezel_ipc_error("invalid SHA-256 hex digest");
        NSString *content = [req[@"content"] isKindOfClass:[NSString class]] ? req[@"content"] : @"Blossom auth";
        NSError *err = nil;
        NSString *auth = build_blossom_auth(verb, sha, content, &err);
        if (!auth) return bezel_ipc_error(err.localizedDescription.UTF8String ?: "Blossom auth failed");
        return bezel_json_from_obj(@{@"authorization": auth});
    }

    return bezel_ipc_error("unknown identity action");
}

static char *handle_relay(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"connect"]) {
        NSString *sockId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        NSString *urlStr = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        if (sockId.length == 0 || !is_allowed_network_url(urlStr)) {
            return bezel_ipc_error("invalid relay WebSocket URL");
        }
        NSURL *url = [NSURL URLWithString:urlStr];
        if (!url) return bezel_ipc_error("malformed relay URL");

        [gStateLock lock];
        NSURLSessionWebSocketTask *prev = gSockets[sockId];
        if (prev) {
            [gSockets removeObjectForKey:sockId];
            [prev cancelWithCloseCode:NSURLSessionWebSocketCloseCodeGoingAway reason:nil];
        }
        NSURLSessionWebSocketTask *task = [gSession webSocketTaskWithURL:url];
        task.taskDescription = sockId;
        task.maximumMessageSize = 16 * 1024 * 1024;
        gSockets[sockId] = task;
        [gStateLock unlock];

        [task resume];
        start_ws_receive_loop(sockId, task);

        return bezel_json_from_obj(@{@"id": sockId, @"status": @"connecting"});
    }

    if ([action isEqualToString:@"send"]) {
        NSString *sockId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        NSString *msg = [req[@"message"] isKindOfClass:[NSString class]] ? req[@"message"] : @"";
        [gStateLock lock];
        NSURLSessionWebSocketTask *task = gSockets[sockId];
        [gStateLock unlock];
        if (!task) return bezel_ipc_error("relay socket is not connected");

        uint64_t ticket = bezel_ipc_defer();
        NSURLSessionWebSocketMessage *wsMsg = [[NSURLSessionWebSocketMessage alloc] initWithString:msg];
        [task sendMessage:wsMsg completionHandler:^(NSError *error) {
            if (error) {
                bezel_ipc_reject(ticket, error.localizedDescription.UTF8String ?: "WebSocket send failed");
            } else {
                resolve_obj(ticket, @{@"ok": @YES});
            }
        }];
        return NULL;
    }

    if ([action isEqualToString:@"close"]) {
        NSString *sockId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        [gStateLock lock];
        NSURLSessionWebSocketTask *task = gSockets[sockId];
        if (task) [gSockets removeObjectForKey:sockId];
        [gStateLock unlock];
        if (task) {
            [task cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
        }
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"http"] || [action isEqualToString:@"nip11"]) {
        NSString *urlStr = nil;
        NSString *method = @"GET";
        NSDictionary *headers = nil;
        NSString *body = nil;
        BOOL useNip98 = NO;

        if ([action isEqualToString:@"nip11"]) {
            NSString *raw = [req[@"relayUrl"] isKindOfClass:[NSString class]] ? req[@"relayUrl"] : @"";
            urlStr = origin_of_url(raw);
            headers = @{@"Accept": @"application/nostr+json"};
        } else {
            urlStr = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
            method = [req[@"method"] isKindOfClass:[NSString class]] ? req[@"method"] : @"GET";
            headers = [req[@"headers"] isKindOfClass:[NSDictionary class]] ? req[@"headers"] : @{};
            body = [req[@"body"] isKindOfClass:[NSString class]] ? req[@"body"] : nil;
            useNip98 = [req[@"nip98"] boolValue];
        }

        if (!urlStr || !is_allowed_network_url(urlStr)) {
            return bezel_ipc_error("disallowed or invalid HTTP URL");
        }
        NSURL *url = [NSURL URLWithString:urlStr];
        NSMutableURLRequest *mreq = [NSMutableURLRequest requestWithURL:url];
        mreq.HTTPMethod = method.uppercaseString;
        mreq.timeoutInterval = 20.0;
        for (NSString *k in headers) {
            id v = headers[k];
            if ([k isKindOfClass:[NSString class]] && [v isKindOfClass:[NSString class]]) {
                [mreq setValue:(NSString *)v forHTTPHeaderField:k];
            }
        }
        if (body && body.length > 0) {
            mreq.HTTPBody = [body dataUsingEncoding:NSUTF8StringEncoding];
        }
        if (useNip98) {
            NSError *authErr = nil;
            NSString *auth = build_nip98_auth(urlStr, method, body, &authErr);
            if (!auth) return bezel_ipc_error(authErr.localizedDescription.UTF8String ?: "NIP-98 auth failed");
            [mreq setValue:auth forHTTPHeaderField:@"Authorization"];
        }

        uint64_t ticket = bezel_ipc_defer();
        BOOL isNip11 = [action isEqualToString:@"nip11"];
        NSURLSessionDataTask *dt = [gSession dataTaskWithRequest:mreq completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
            if (error) {
                bezel_ipc_reject(ticket, error.localizedDescription.UTF8String ?: "HTTP request failed");
                return;
            }
            NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
            NSInteger status = http ? http.statusCode : 0;
            NSString *bodyStr = data ? ([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"") : @"";
            if (isNip11) {
                id parsed = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
                if ([parsed isKindOfClass:[NSDictionary class]]) {
                    resolve_obj(ticket, parsed);
                } else {
                    resolve_obj(ticket, @{@"name": url.host ?: @"Buzz Relay", @"status": @(status)});
                }
                return;
            }
            NSMutableDictionary *respHeaders = [NSMutableDictionary dictionary];
            if (http.allHeaderFields) {
                for (id k in http.allHeaderFields) {
                    respHeaders[[k description].lowercaseString] = [http.allHeaderFields[k] description];
                }
            }
            resolve_obj(ticket, @{
                @"status": @(status),
                @"headers": respHeaders,
                @"body": bodyStr,
            });
        }];
        [dt resume];
        return NULL;
    }

    return bezel_ipc_error("unknown relay action");
}

static void fetch_blossom_bytes(NSString *relayHttpUrl, NSString *mediaUrl, NSString *shaHint,
                                void (^completion)(NSData *data, NSString *mime, BOOL cached, NSString *errMsg)) {
    NSString *allowedOrigin = origin_of_url(relayHttpUrl);
    if (!allowedOrigin || !is_same_relay_origin(mediaUrl, relayHttpUrl)) {
        completion(nil, nil, NO, @"Blocked media request outside configured relay origin");
        return;
    }

    /* Strict SHA-256 hex validation prevents any path traversal into the cache directory */
    NSString *sha = nil;
    if ([shaHint isKindOfClass:[NSString class]] && shaHint.length > 0) {
        NSString *lower = shaHint.lowercaseString;
        if (!is_valid_sha256_hex(lower)) {
            completion(nil, nil, NO, @"Invalid media SHA-256 digest");
            return;
        }
        sha = lower;
    } else {
        NSRegularExpression *re = [NSRegularExpression regularExpressionWithPattern:@"([0-9a-fA-F]{64})(?:\\.[a-zA-Z0-9]+)?$" options:0 error:nil];
        NSTextCheckingResult *m = [re firstMatchInString:mediaUrl options:0 range:NSMakeRange(0, mediaUrl.length)];
        if (m && m.numberOfRanges > 1) {
            NSString *cand = [mediaUrl substringWithRange:[m rangeAtIndex:1]].lowercaseString;
            if (is_valid_sha256_hex(cand)) sha = cand;
        }
    }

    /* Namespace cache entries by relay origin hash + validated 64-char hex sha */
    NSString *cacheKey = sha ? [NSString stringWithFormat:@"%@_%@", sha256_prefix16(allowedOrigin), sha] : nil;
    NSString *cacheFile = cacheKey ? [hornet_media_cache_dir() stringByAppendingPathComponent:cacheKey] : nil;
    NSString *metaFile = cacheFile ? [cacheFile stringByAppendingString:@".mime"] : nil;
    if (cacheFile && [[NSFileManager defaultManager] fileExistsAtPath:cacheFile]) {
        NSData *cached = [NSData dataWithContentsOfFile:cacheFile];
        if (cached && cached.length > 0) {
            NSString *mime = [NSString stringWithContentsOfFile:metaFile encoding:NSUTF8StringEncoding error:nil] ?: @"application/octet-stream";
            [[NSFileManager defaultManager] setAttributes:@{NSFileModificationDate: [NSDate date]} ofItemAtPath:cacheFile error:nil];
            completion(cached, mime, YES, nil);
            return;
        }
    }

    NSURL *url = [NSURL URLWithString:mediaUrl];
    if (!url) {
        completion(nil, nil, NO, @"Invalid media URL");
        return;
    }
    NSMutableURLRequest *mreq = [NSMutableURLRequest requestWithURL:url];
    mreq.timeoutInterval = 30.0;
    if (sha) {
        NSError *authErr = nil;
        NSString *auth = build_blossom_auth(@"get", sha, @"Read media", &authErr);
        if (auth) {
            [mreq setValue:auth forHTTPHeaderField:@"Authorization"];
        }
    }
    NSURLSessionDataTask *dt = [gSession dataTaskWithRequest:mreq completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if (error || !data) {
            completion(nil, nil, NO, error.localizedDescription ?: @"Media download failed");
            return;
        }
        NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
        /* Reject if final response was a blocked redirect or non-2xx */
        if (!http || http.statusCode < 200 || http.statusCode >= 300) {
            completion(nil, nil, NO, [NSString stringWithFormat:@"Media load failed (HTTP %ld)", (long)(http ? http.statusCode : 0)]);
            return;
        }
        if (!is_same_relay_origin(http.URL.absoluteString, allowedOrigin)) {
            completion(nil, nil, NO, @"Blocked cross-origin media redirect");
            return;
        }
        /* Verify SHA-256 of downloaded bytes when a hash was expected */
        if (sha) {
            uint8_t actual[32], expected[32];
            hornet_sha256((const uint8_t *)data.bytes, data.length, actual);
            if (hornet_hex_decode(sha.UTF8String, expected, 32) != 0 || !hornet_ct_equal(actual, expected, 32)) {
                completion(nil, nil, NO, @"Media SHA-256 verification failed");
                return;
            }
        }
        NSString *mime = http.MIMEType ?: @"application/octet-stream";
        if (cacheFile && data.length > 0 && data.length <= kMaxUploadBytes) {
            [data writeToFile:cacheFile atomically:YES];
            enforce_private_file_perms(cacheFile);
            [mime writeToFile:metaFile atomically:YES encoding:NSUTF8StringEncoding error:nil];
            enforce_private_file_perms(metaFile);
            dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
                enforce_media_cache_limit();
            });
        }
        completion(data, mime, NO, nil);
    }];
    dt.taskDescription = [@"blossom-origin:" stringByAppendingString:allowedOrigin];
    [dt resume];
}

static char *upload_media_bytes(NSString *relayHttp, NSString *filename, NSString *mimeType, NSData *raw, BOOL includePreview) {
    if (!relayHttp || !is_allowed_network_url(relayHttp)) {
        return bezel_ipc_error("invalid relay URL for upload");
    }
    if (!raw || raw.length == 0 || raw.length > kMaxUploadBytes) {
        return bezel_ipc_error("upload payload is empty or exceeds 50 MB limit");
    }

    uint8_t digest[32];
    hornet_sha256((const uint8_t *)raw.bytes, raw.length, digest);
    char shaHex[65];
    hornet_hex_encode(digest, 32, shaHex);
    NSString *shaStr = [NSString stringWithUTF8String:shaHex];

    NSError *authErr = nil;
    NSString *auth = build_blossom_auth(@"upload", shaStr, [@"Upload " stringByAppendingString:filename], &authErr);
    if (!auth) return bezel_ipc_error(authErr.localizedDescription.UTF8String ?: "Blossom upload auth failed");

    NSURL *uploadUrl = [NSURL URLWithString:[relayHttp stringByAppendingString:@"/upload"]];
    NSMutableURLRequest *mreq = [NSMutableURLRequest requestWithURL:uploadUrl];
    mreq.HTTPMethod = @"PUT";
    mreq.HTTPBody = raw;
    mreq.timeoutInterval = 60.0;
    [mreq setValue:auth forHTTPHeaderField:@"Authorization"];
    [mreq setValue:mimeType forHTTPHeaderField:@"Content-Type"];
    [mreq setValue:shaStr forHTTPHeaderField:@"X-SHA-256"];

    uint64_t ticket = bezel_ipc_defer();
    NSURLSessionDataTask *dt = [gSession dataTaskWithRequest:mreq completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        if (error) {
            bezel_ipc_reject(ticket, error.localizedDescription.UTF8String ?: "Upload failed");
            return;
        }
        NSHTTPURLResponse *http = [response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)response : nil;
        if (!http || http.statusCode < 200 || http.statusCode >= 300) {
            NSString *txt = data ? ([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] ?: @"") : @"";
            NSString *msg = [NSString stringWithFormat:@"Upload failed (%ld): %@", (long)(http ? http.statusCode : 0), txt];
            bezel_ipc_reject(ticket, msg.UTF8String);
            return;
        }
        NSDictionary *desc = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        NSString *finalUrl = ([desc isKindOfClass:[NSDictionary class]] && [desc[@"url"] isKindOfClass:[NSString class]])
            ? desc[@"url"]
            : [NSString stringWithFormat:@"%@/media/%@", relayHttp, shaStr];
        NSString *finalSha = ([desc isKindOfClass:[NSDictionary class]] && [desc[@"sha256"] isKindOfClass:[NSString class]])
            ? [desc[@"sha256"] lowercaseString] : shaStr;
        NSString *finalMime = ([desc isKindOfClass:[NSDictionary class]] && [desc[@"type"] isKindOfClass:[NSString class]])
            ? desc[@"type"] : mimeType;

        if (is_valid_sha256_hex(finalSha) && raw.length <= kMaxUploadBytes) {
            NSString *cacheKey = [NSString stringWithFormat:@"%@_%@", sha256_prefix16(relayHttp), finalSha];
            NSString *cacheFile = [hornet_media_cache_dir() stringByAppendingPathComponent:cacheKey];
            NSString *metaFile = [cacheFile stringByAppendingString:@".mime"];
            [raw writeToFile:cacheFile atomically:YES];
            enforce_private_file_perms(cacheFile);
            [finalMime writeToFile:metaFile atomically:YES encoding:NSUTF8StringEncoding error:nil];
            enforce_private_file_perms(metaFile);
            enforce_media_cache_limit();
        }

        NSMutableDictionary *result = [NSMutableDictionary dictionaryWithDictionary:@{
            @"url": finalUrl,
            @"sha256": finalSha,
            @"mimeType": finalMime,
            @"filename": filename,
            @"size": @(raw.length),
        }];
        if ([desc isKindOfClass:[NSDictionary class]] && [desc[@"dim"] isKindOfClass:[NSString class]]) {
            result[@"dim"] = desc[@"dim"];
        }
        if (includePreview && [finalMime hasPrefix:@"image/"] && raw.length <= (8U * 1024U * 1024U)) {
            NSString *previewB64 = [raw base64EncodedStringWithOptions:0];
            result[@"previewDataUrl"] = [NSString stringWithFormat:@"data:%@;base64,%@", finalMime, previewB64];
        }
        resolve_obj(ticket, result);
    }];
    dt.taskDescription = [@"blossom-origin:" stringByAppendingString:relayHttp];
    [dt resume];
    return NULL;
}

static char *handle_media(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"upload"]) {
        NSString *relayHttp = origin_of_url(req[@"relayHttpUrl"]);
        NSString *filename = [req[@"filename"] isKindOfClass:[NSString class]] ? req[@"filename"] : @"attachment";
        NSString *mimeType = [req[@"mimeType"] isKindOfClass:[NSString class]] ? req[@"mimeType"] : @"application/octet-stream";
        NSString *b64 = [req[@"base64"] isKindOfClass:[NSString class]] ? req[@"base64"] : @"";
        NSData *raw = [[NSData alloc] initWithBase64EncodedString:b64 options:NSDataBase64DecodingIgnoreUnknownCharacters];
        return upload_media_bytes(relayHttp, filename, mimeType, raw, NO);
    }

    if ([action isEqualToString:@"uploadPath"]) {
        NSString *relayHttp = origin_of_url(req[@"relayHttpUrl"]);
        NSString *path = [req[@"path"] isKindOfClass:[NSString class]] ? req[@"path"] : @"";
        if (path.length == 0) {
            return bezel_ipc_error("missing file path for upload");
        }
        BOOL isDir = NO;
        NSFileManager *fm = [NSFileManager defaultManager];
        if (![fm fileExistsAtPath:path isDirectory:&isDir] || isDir) {
            return bezel_ipc_error("dropped path is not a readable file");
        }
        NSDictionary *attrs = [fm attributesOfItemAtPath:path error:nil];
        unsigned long long fileSize = [attrs fileSize];
        if (fileSize == 0 || fileSize > kMaxUploadBytes) {
            return bezel_ipc_error("file is empty or exceeds 50 MB limit");
        }
        NSError *readErr = nil;
        NSData *raw = [NSData dataWithContentsOfFile:path options:NSDataReadingMappedIfSafe error:&readErr];
        if (!raw || readErr) {
            return bezel_ipc_error(readErr.localizedDescription.UTF8String ?: "could not read file for upload");
        }
        NSString *filename = [path lastPathComponent];
        if (filename.length == 0) filename = @"attachment";
        NSString *mimeType = infer_mime_for_path(path);
        return upload_media_bytes(relayHttp, filename, mimeType, raw, YES);
    }

    if ([action isEqualToString:@"fetch"]) {
        NSString *relayHttp = [req[@"relayHttpUrl"] isKindOfClass:[NSString class]] ? req[@"relayHttpUrl"] : @"";
        NSString *url = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        NSString *sha = [req[@"sha256"] isKindOfClass:[NSString class]] ? req[@"sha256"] : @"";
        uint64_t ticket = bezel_ipc_defer();
        fetch_blossom_bytes(relayHttp, url, sha, ^(NSData *data, NSString *mime, BOOL cached, NSString *errMsg) {
            if (!data || errMsg) {
                bezel_ipc_reject(ticket, errMsg.UTF8String ?: "Media fetch failed");
                return;
            }
            NSString *b64 = [data base64EncodedStringWithOptions:0];
            NSString *dataUrl = [NSString stringWithFormat:@"data:%@;base64,%@", mime ?: @"application/octet-stream", b64];
            resolve_obj(ticket, @{
                @"dataUrl": dataUrl,
                @"mimeType": mime ?: @"application/octet-stream",
                @"size": @(data.length),
                @"cached": @(cached),
            });
        });
        return NULL;
    }

    if ([action isEqualToString:@"saveDownload"]) {
        NSString *relayHttp = [req[@"relayHttpUrl"] isKindOfClass:[NSString class]] ? req[@"relayHttpUrl"] : @"";
        NSString *url = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        NSString *sha = [req[@"sha256"] isKindOfClass:[NSString class]] ? req[@"sha256"] : @"";
        NSString *rawName = [req[@"filename"] isKindOfClass:[NSString class]] ? req[@"filename"] : @"hornet-file";
        NSString *cleanName = [[rawName lastPathComponent] stringByReplacingOccurrencesOfString:@"/" withString:@"_"];
        if (cleanName.length == 0 || [cleanName hasPrefix:@"."]) cleanName = @"hornet-file";

        uint64_t ticket = bezel_ipc_defer();
        fetch_blossom_bytes(relayHttp, url, sha, ^(NSData *data, NSString *mime, BOOL cached, NSString *errMsg) {
            (void)mime; (void)cached;
            if (!data || errMsg) {
                bezel_ipc_reject(ticket, errMsg.UTF8String ?: "Download failed");
                return;
            }
            NSString *downloads = [NSHomeDirectory() stringByAppendingPathComponent:@"Downloads"];
            NSString *dest = [downloads stringByAppendingPathComponent:cleanName];
            NSFileManager *fm = [NSFileManager defaultManager];
            if ([fm fileExistsAtPath:dest]) {
                NSString *stem = [cleanName stringByDeletingPathExtension];
                NSString *ext = [cleanName pathExtension];
                for (int i = 1; i < 1000; i++) {
                    NSString *cand = ext.length > 0
                        ? [NSString stringWithFormat:@"%@ (%d).%@", stem, i, ext]
                        : [NSString stringWithFormat:@"%@ (%d)", stem, i];
                    NSString *full = [downloads stringByAppendingPathComponent:cand];
                    if (![fm fileExistsAtPath:full]) { dest = full; break; }
                }
            }
            NSError *werr = nil;
            if (![data writeToFile:dest options:NSDataWritingAtomic error:&werr]) {
                bezel_ipc_reject(ticket, werr.localizedDescription.UTF8String ?: "Failed to save download");
                return;
            }
            /* Apply macOS Gatekeeper quarantine flag to downloaded attachments */
            NSString *qVal = [NSString stringWithFormat:@"0081;%08lx;Hornet;", (unsigned long)time(NULL)];
            const char *qStr = qVal.UTF8String;
            (void)setxattr(dest.UTF8String, "com.apple.quarantine", qStr, strlen(qStr), 0, 0);
            resolve_obj(ticket, @{@"path": dest, @"size": @(data.length)});
        });
        return NULL;
    }

    if ([action isEqualToString:@"revealFile"]) {
        NSString *path = [req[@"path"] isKindOfClass:[NSString class]] ? req[@"path"] : @"";
        if (path.length == 0) return bezel_ipc_error("missing file path");
        NSURL *u = [NSURL fileURLWithPath:path];
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[u]];
        });
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"copyImage"]) {
        NSString *relayHttp = [req[@"relayHttpUrl"] isKindOfClass:[NSString class]] ? req[@"relayHttpUrl"] : @"";
        NSString *url = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        NSString *sha = [req[@"sha256"] isKindOfClass:[NSString class]] ? req[@"sha256"] : @"";
        uint64_t ticket = bezel_ipc_defer();
        fetch_blossom_bytes(relayHttp, url, sha, ^(NSData *data, NSString *mime, BOOL cached, NSString *errMsg) {
            (void)mime; (void)cached;
            if (!data || errMsg) {
                bezel_ipc_reject(ticket, errMsg.UTF8String ?: "Failed to load image");
                return;
            }
            dispatch_async(dispatch_get_main_queue(), ^{
                NSImage *img = [[NSImage alloc] initWithData:data];
                if (!img) {
                    bezel_ipc_reject(ticket, "Invalid image data");
                    return;
                }
                NSPasteboard *pb = [NSPasteboard generalPasteboard];
                [pb clearContents];
                [pb writeObjects:@[img]];
                resolve_obj(ticket, @{@"ok": @YES});
            });
        });
        return NULL;
    }

    if ([action isEqualToString:@"cacheUsage"]) {
        NSString *dir = hornet_media_cache_dir();
        NSFileManager *fm = [NSFileManager defaultManager];
        NSArray<NSString *> *names = [fm contentsOfDirectoryAtPath:dir error:nil] ?: @[];
        uint64_t total = 0;
        NSUInteger count = 0;
        for (NSString *n in names) {
            if ([n hasPrefix:@"."] || [n hasSuffix:@".mime"]) continue;
            NSDictionary *a = [fm attributesOfItemAtPath:[dir stringByAppendingPathComponent:n] error:nil];
            total += [a[NSFileSize] unsignedLongLongValue];
            count++;
        }
        return bezel_json_from_obj(@{@"bytes": @(total), @"files": @(count), @"maxBytes": @(kMediaCacheMaxBytes)});
    }

    if ([action isEqualToString:@"cacheClear"]) {
        NSString *dir = hornet_media_cache_dir();
        NSFileManager *fm = [NSFileManager defaultManager];
        NSArray<NSString *> *names = [fm contentsOfDirectoryAtPath:dir error:nil] ?: @[];
        uint64_t freed = 0;
        for (NSString *n in names) {
            NSString *p = [dir stringByAppendingPathComponent:n];
            NSDictionary *a = [fm attributesOfItemAtPath:p error:nil];
            freed += [a[NSFileSize] unsignedLongLongValue];
            [fm removeItemAtPath:p error:nil];
        }
        return bezel_json_from_obj(@{@"ok": @YES, @"freedBytes": @(freed)});
    }

    return bezel_ipc_error("unknown media action");
}

static NSDictionary *save_plugin_record(NSString *finalId, NSMutableDictionary *manifest, NSString *sourceCode, NSString *actualSha, NSString *sourceUrl) {
    NSString *pdir = [hornet_support_dir() stringByAppendingPathComponent:@"plugins"];
    [[NSFileManager defaultManager] createDirectoryAtPath:pdir
                              withIntermediateDirectories:YES
                                               attributes:@{NSFilePosixPermissions: @0700}
                                                    error:nil];
    enforce_private_dir_perms(pdir);
    NSString *jsPath = [pdir stringByAppendingPathComponent:[finalId stringByAppendingString:@".js"]];
    [sourceCode writeToFile:jsPath atomically:YES encoding:NSUTF8StringEncoding error:nil];
    enforce_private_file_perms(jsPath);

    NSString *regPath = [pdir stringByAppendingPathComponent:@"registry.json"];
    NSData *regData = [NSData dataWithContentsOfFile:regPath];
    NSMutableDictionary *reg = regData ? [[NSJSONSerialization JSONObjectWithData:regData options:NSJSONReadingMutableContainers error:nil] mutableCopy] : nil;
    if (![reg isKindOfClass:[NSMutableDictionary class]]) reg = [@{@"version": @1, @"installed": [NSMutableDictionary dictionary]} mutableCopy];
    NSMutableDictionary *installed = [reg[@"installed"] mutableCopy] ?: [NSMutableDictionary dictionary];
    installed[finalId] = @{
        @"manifest": manifest,
        @"sha256": actualSha,
        @"sourceUrl": sourceUrl ?: @"",
        @"enabled": @YES,
    };
    reg[@"installed"] = installed;
    NSData *outReg = [NSJSONSerialization dataWithJSONObject:reg options:0 error:nil];
    [outReg writeToFile:regPath atomically:YES];
    enforce_private_file_perms(regPath);

    return @{
        @"id": finalId,
        @"name": manifest[@"name"] ?: finalId,
        @"description": manifest[@"description"] ?: @"",
        @"source": @"installed",
        @"enabled": @YES,
        @"apiVersion": @1,
        @"sha256": actualSha,
        @"sourceUrl": sourceUrl ?: @"",
    };
}

static char *handle_plugins_macos(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"importFolder"]) {
        NSString *folderPath = [req[@"path"] isKindOfClass:[NSString class]] ? req[@"path"] : nil;
        if (folderPath.length == 0) {
            if ([NSApp activationPolicy] != NSApplicationActivationPolicyRegular) {
                return bezel_ipc_error("importFolder requires a path in headless mode");
            }
            __block NSString *picked = nil;
            void (^pick)(void) = ^{
                NSOpenPanel *panel = [NSOpenPanel openPanel];
                panel.canChooseDirectories = YES;
                panel.canChooseFiles = NO;
                panel.allowsMultipleSelection = NO;
                panel.prompt = @"Import Plugin";
                if ([panel runModal] == NSModalResponseOK) {
                    picked = panel.URL.path;
                }
            };
            if ([NSThread isMainThread]) pick();
            else dispatch_sync(dispatch_get_main_queue(), pick);
            if (picked.length == 0) return bezel_ipc_error("Plugin folder import cancelled");
            folderPath = picked;
        }

        NSString *manifestPath = [folderPath stringByAppendingPathComponent:@"manifest.json"];
        NSString *jsPath = [folderPath stringByAppendingPathComponent:@"plugin.js"];
        if (![[NSFileManager defaultManager] fileExistsAtPath:jsPath]) {
            jsPath = [folderPath stringByAppendingPathComponent:@"index.js"];
        }
        /* Reject symbolic links for plugin files */
        struct stat st;
        if (lstat(jsPath.UTF8String, &st) != 0 || !S_ISREG(st.st_mode)) {
            return bezel_ipc_error("Plugin folder must contain a regular plugin.js or index.js file");
        }
        NSData *jsData = [NSData dataWithContentsOfFile:jsPath];
        NSString *sourceCode = jsData ? [[NSString alloc] initWithData:jsData encoding:NSUTF8StringEncoding] : nil;
        if (sourceCode.length == 0) return bezel_ipc_error("Could not read plugin source");

        NSMutableDictionary *manifest = [NSMutableDictionary dictionary];
        if (lstat(manifestPath.UTF8String, &st) == 0 && S_ISREG(st.st_mode)) {
            NSData *mData = [NSData dataWithContentsOfFile:manifestPath];
            id mObj = mData ? [NSJSONSerialization JSONObjectWithData:mData options:0 error:nil] : nil;
            if ([mObj isKindOfClass:[NSDictionary class]]) [manifest addEntriesFromDictionary:(NSDictionary *)mObj];
        }
        NSString *finalId = [manifest[@"id"] isKindOfClass:[NSString class]] ? manifest[@"id"] : [folderPath lastPathComponent];
        if (finalId.length == 0 || [finalId containsString:@"/"] || [finalId containsString:@".."] || [finalId containsString:@"\\"]) {
            return bezel_ipc_error("Invalid plugin identifier in manifest.json");
        }
        if (!manifest[@"id"]) manifest[@"id"] = finalId;
        if (!manifest[@"name"]) manifest[@"name"] = finalId;
        if (!manifest[@"apiVersion"]) manifest[@"apiVersion"] = @1;

        uint8_t digest[32];
        hornet_sha256((const uint8_t *)jsData.bytes, jsData.length, digest);
        char shaHex[65];
        hornet_hex_encode(digest, 32, shaHex);
        NSString *actualSha = [NSString stringWithUTF8String:shaHex];

        NSDictionary *rec = save_plugin_record(finalId, manifest, sourceCode, actualSha, [@"file://" stringByAppendingString:folderPath]);
        return bezel_json_from_obj(@{@"plugin": rec});
    }

    if (![action isEqualToString:@"importUrl"]) return NULL;

    NSString *pluginId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
    NSString *urlStr = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
    NSString *expectedSha = [req[@"sha256"] isKindOfClass:[NSString class]] ? ((NSString *)req[@"sha256"]).lowercaseString : @"";
    if (urlStr.length == 0 || !is_allowed_network_url(urlStr)) {
        return bezel_ipc_error("invalid plugin URL");
    }

    uint64_t ticket = bezel_ipc_defer();
    NSURL *u = [NSURL URLWithString:urlStr];
    NSURLSessionDataTask *dt = [gSession dataTaskWithURL:u completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
        if (error || !data) {
            bezel_ipc_reject(ticket, error.localizedDescription.UTF8String ?: "Failed to download plugin");
            return;
        }
        NSHTTPURLResponse *http = [resp isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)resp : nil;
        if (http && (http.statusCode < 200 || http.statusCode >= 300)) {
            bezel_ipc_reject(ticket, "Plugin download returned non-2xx status");
            return;
        }
        uint8_t digest[32];
        hornet_sha256((const uint8_t *)data.bytes, data.length, digest);
        char shaHex[65];
        hornet_hex_encode(digest, 32, shaHex);
        NSString *actualSha = [NSString stringWithUTF8String:shaHex];
        if (expectedSha.length == 64 && ![actualSha isEqualToString:expectedSha]) {
            bezel_ipc_reject(ticket, "Plugin SHA-256 verification failed");
            return;
        }

        NSString *sourceCode = nil;
        NSMutableDictionary *manifest = [NSMutableDictionary dictionary];
        id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if ([parsed isKindOfClass:[NSDictionary class]]) {
            NSDictionary *d = (NSDictionary *)parsed;
            if ([d[@"manifest"] isKindOfClass:[NSDictionary class]]) {
                [manifest addEntriesFromDictionary:d[@"manifest"]];
            }
            if ([d[@"files"] isKindOfClass:[NSDictionary class]]) {
                NSDictionary *files = d[@"files"];
                sourceCode = files[@"plugin.js"] ?: files[@"index.js"];
            } else if ([d[@"code"] isKindOfClass:[NSString class]]) {
                sourceCode = d[@"code"];
            } else if ([d[@"source"] isKindOfClass:[NSString class]]) {
                sourceCode = d[@"source"];
            }
        } else {
            sourceCode = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        }
        if (!sourceCode || sourceCode.length == 0) {
            bezel_ipc_reject(ticket, "Downloaded plugin bundle has no JavaScript source");
            return;
        }
        NSString *finalId = pluginId.length > 0 ? pluginId : ([manifest[@"id"] isKindOfClass:[NSString class]] ? manifest[@"id"] : @"custom.plugin");
        if ([finalId containsString:@"/"] || [finalId containsString:@".."] || [finalId containsString:@"\\"]) {
            bezel_ipc_reject(ticket, "Invalid plugin identifier");
            return;
        }
        if (!manifest[@"id"]) manifest[@"id"] = finalId;
        if (!manifest[@"name"]) manifest[@"name"] = finalId;
        if (!manifest[@"apiVersion"]) manifest[@"apiVersion"] = @1;

        NSDictionary *rec = save_plugin_record(finalId, manifest, sourceCode, actualSha, urlStr);
        resolve_obj(ticket, @{@"plugin": rec});
    }];
    [dt resume];
    return NULL;
}

static char *handle_shell(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"setBadge"]) {
        NSInteger count = [req[@"count"] integerValue];
        BOOL unread = [req[@"unread"] boolValue];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (count > 0) {
                NSApp.dockTile.badgeLabel = count > 99 ? @"99+" : [NSString stringWithFormat:@"%ld", (long)count];
            } else if (unread) {
                NSApp.dockTile.badgeLabel = @"•";
            } else {
                NSApp.dockTile.badgeLabel = nil;
            }
        });
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"notify"]) {
        NSString *title = [req[@"title"] isKindOfClass:[NSString class]] ? req[@"title"] : @"Hornet";
        NSString *body = [req[@"body"] isKindOfClass:[NSString class]] ? req[@"body"] : @"";
        NSString *commId = [req[@"communityId"] isKindOfClass:[NSString class]] ? req[@"communityId"] : @"";
        NSString *chanId = [req[@"channelId"] isKindOfClass:[NSString class]] ? req[@"channelId"] : @"";
        if ([[NSBundle mainBundle] bundleIdentifier] != nil) {
            UNMutableNotificationContent *content = [UNMutableNotificationContent new];
            content.title = title;
            content.body = body;
            content.sound = [UNNotificationSound defaultSound];
            content.userInfo = @{@"communityId": commId, @"channelId": chanId};
            UNNotificationRequest *nr = [UNNotificationRequest requestWithIdentifier:[[NSUUID UUID] UUIDString]
                                                                             content:content
                                                                             trigger:nil];
            [[UNUserNotificationCenter currentNotificationCenter] addNotificationRequest:nr withCompletionHandler:nil];
        }
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"notificationPermission"]) {
        BOOL request = [req[@"request"] boolValue];
        if ([[NSBundle mainBundle] bundleIdentifier] == nil) {
            return bezel_dup_str("{\"state\":\"granted\"}");
        }
        uint64_t ticket = bezel_ipc_defer();
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        if (request) {
            [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge)
                                  completionHandler:^(BOOL granted, NSError *error) {
                (void)error;
                resolve_obj(ticket, @{@"state": granted ? @"granted" : @"denied"});
            }];
        } else {
            [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                NSString *st = @"prompt";
                if (settings.authorizationStatus == UNAuthorizationStatusAuthorized ||
                    settings.authorizationStatus == UNAuthorizationStatusProvisional) st = @"granted";
                else if (settings.authorizationStatus == UNAuthorizationStatusDenied) st = @"denied";
                resolve_obj(ticket, @{@"state": st});
            }];
        }
        return NULL;
    }

    if ([action isEqualToString:@"takeDeepLinks"]) {
        [gStateLock lock];
        NSArray *copy = [gPendingDeepLinks copy];
        [gPendingDeepLinks removeAllObjects];
        [gStateLock unlock];
        return bezel_json_from_obj(@{@"urls": copy ?: @[]});
    }

    if ([action isEqualToString:@"openUrl"]) {
        NSString *urlStr = [req[@"url"] isKindOfClass:[NSString class]] ? req[@"url"] : @"";
        NSURL *u = [NSURL URLWithString:urlStr];
        NSString *scheme = u.scheme.lowercaseString;
        if (!u || (![scheme isEqualToString:@"https"] && ![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"mailto"])) {
            return bezel_ipc_error("disallowed external URL scheme");
        }
        dispatch_async(dispatch_get_main_queue(), ^{
            [[NSWorkspace sharedWorkspace] openURL:u];
        });
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"clipboardReadImage"]) {
        __block NSDictionary *res = nil;
        void (^readBlock)(void) = ^{
            NSPasteboard *pb = [NSPasteboard generalPasteboard];
            NSData *imgData = [pb dataForType:NSPasteboardTypePNG];
            NSString *mime = @"image/png";
            NSString *fname = @"pasted-image.png";
            if (!imgData) {
                NSData *tiff = [pb dataForType:NSPasteboardTypeTIFF];
                if (tiff) {
                    NSBitmapImageRep *rep = [NSBitmapImageRep imageRepWithData:tiff];
                    imgData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
                }
            }
            if (!imgData) {
                NSArray<NSURL *> *urls = [pb readObjectsForClasses:@[NSURL.class]
                                                           options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
                NSURL *first = urls.firstObject;
                if (first && first.isFileURL) {
                    NSString *ext = first.pathExtension.lowercaseString;
                    UTType *ut = ext.length > 0 ? [UTType typeWithFilenameExtension:ext] : nil;
                    if (ut && [ut conformsToType:UTTypeImage]) {
                        NSData *fileBytes = [NSData dataWithContentsOfURL:first options:NSDataReadingMappedIfSafe error:nil];
                        if (fileBytes && fileBytes.length > 0 && fileBytes.length <= kMaxUploadBytes) {
                            imgData = fileBytes;
                            mime = ut.preferredMIMEType ?: @"image/png";
                            fname = first.lastPathComponent.length > 0 ? first.lastPathComponent : @"pasted-image.png";
                        }
                    }
                }
            }
            if (imgData && imgData.length > 0 && imgData.length <= kMaxUploadBytes) {
                res = @{
                    @"base64": [imgData base64EncodedStringWithOptions:0],
                    @"mimeType": mime,
                    @"filename": fname,
                };
            }
        };
        if ([NSThread isMainThread]) readBlock();
        else dispatch_sync(dispatch_get_main_queue(), readBlock);
        return res ? bezel_json_from_obj(res) : bezel_dup_str("null");
    }

    if ([action isEqualToString:@"keepAwake"]) {
        BOOL hold = [req[@"hold"] boolValue];
        [gStateLock lock];
        if (hold && !gKeepAwakeActive) {
            IOReturn r = IOPMAssertionCreateWithName(
                kIOPMAssertionTypePreventUserIdleSystemSleep,
                kIOPMAssertionLevelOn,
                CFSTR("Hornet active huddle or agent session"),
                &gKeepAwakeAssertion);
            gKeepAwakeActive = (r == kIOReturnSuccess);
        } else if (!hold && gKeepAwakeActive) {
            IOPMAssertionRelease(gKeepAwakeAssertion);
            gKeepAwakeAssertion = 0;
            gKeepAwakeActive = NO;
        }
        [gStateLock unlock];
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"appInfo"]) {
        return bezel_json_from_obj(@{
            @"name": @"Hornet",
            @"version": hornet_app_version(),
            @"bezelVersion": [NSString stringWithUTF8String:bezel_version() ?: "0.7.13"],
            @"clackVersion": @"0.10.12",
            @"platform": @"macos",
        });
    }

    if ([action isEqualToString:@"titleBarDoubleClick"]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            NSWindow *w = [NSApp mainWindow] ?: NSApp.windows.firstObject;
            [w performZoom:nil];
        });
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"checkUpdate"]) {
        if (getenv("HORNET_NO_UPDATE_CHECK") || getenv("BEZEL_NO_UPDATE_CHECK")) {
            return bezel_json_from_obj(@{@"current": @"0.1.2", @"latest": [NSNull null], @"updateAvailable": @NO, @"releaseUrl": [NSNull null]});
        }
        uint64_t ticket = bezel_ipc_defer();
        NSURL *u = [NSURL URLWithString:@"https://api.github.com/repos/michael-berardi/hornet/releases/latest"];
        NSMutableURLRequest *mreq = [NSMutableURLRequest requestWithURL:u];
        mreq.timeoutInterval = 4.0;
        [mreq setValue:@"hornet-update-check" forHTTPHeaderField:@"User-Agent"];
        [mreq setValue:@"application/vnd.github+json" forHTTPHeaderField:@"Accept"];
        NSURLSessionDataTask *dt = [gSession dataTaskWithRequest:mreq completionHandler:^(NSData *data, NSURLResponse *resp, NSError *error) {
            (void)resp;
            if (error || !data) {
                resolve_obj(ticket, @{@"current": @"0.1.2", @"latest": [NSNull null], @"updateAvailable": @NO, @"releaseUrl": [NSNull null]});
                return;
            }
            NSDictionary *d = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            NSString *tag = [d[@"tag_name"] isKindOfClass:[NSString class]] ? d[@"tag_name"] : nil;
            NSString *latest = [tag hasPrefix:@"v"] ? [tag substringFromIndex:1] : tag;
            NSString *htmlUrl = [d[@"html_url"] isKindOfClass:[NSString class]] ? d[@"html_url"] : nil;
            BOOL newer = (latest != nil && ![latest isEqualToString:@"0.1.2"] && [latest compare:@"0.1.2" options:NSNumericSearch] == NSOrderedDescending);
            resolve_obj(ticket, @{
                @"current": @"0.1.2",
                @"latest": latest ?: (id)[NSNull null],
                @"updateAvailable": @(newer),
                @"releaseUrl": htmlUrl ?: (id)[NSNull null],
            });
        }];
        [dt resume];
        return NULL;
    }

    return bezel_ipc_error("unknown shell action");
}

static NSString *find_executable_in_path(NSString *name) {
    NSString *pathEnv = NSProcessInfo.processInfo.environment[@"PATH"] ?: @"";
    NSMutableArray<NSString *> *dirs = [[pathEnv componentsSeparatedByString:@":"] mutableCopy];
    [dirs addObject:[NSHomeDirectory() stringByAppendingPathComponent:@".local/bin"]];
    [dirs addObject:@"/opt/homebrew/bin"];
    [dirs addObject:@"/usr/local/bin"];
    [dirs addObject:@"/usr/bin"];
    [dirs addObject:@"/bin"];
    NSFileManager *fm = [NSFileManager defaultManager];
    for (NSString *d in dirs) {
        if (d.length == 0) continue;
        NSString *full = [d stringByAppendingPathComponent:name];
        if ([fm isExecutableFileAtPath:full]) return full;
    }
    return nil;
}

static BOOL is_allowed_agent_command(NSString *cmd) {
    NSSet<NSString *> *allowed = [NSSet setWithObjects:@"claude", @"codex", @"goose", @"pi", @"gauss", @"zsh", @"bash", nil];
    return [allowed containsObject:cmd];
}

/* Count trailing incomplete UTF-8 bytes at end of buffer (0..3) */
static size_t incomplete_utf8_tail(const uint8_t *buf, size_t len) {
    if (len == 0) return 0;
    size_t maxBack = len < 4 ? len : 4;
    for (size_t back = 1; back <= maxBack; back++) {
        uint8_t b = buf[len - back];
        if ((b & 0x80) == 0) return 0; /* ASCII */
        if ((b & 0xC0) == 0xC0) {
            size_t needed = 0;
            if ((b & 0xE0) == 0xC0) needed = 2;
            else if ((b & 0xF0) == 0xE0) needed = 3;
            else if ((b & 0xF8) == 0xF0) needed = 4;
            else return 0;
            return (back < needed) ? back : 0;
        }
    }
    return 0;
}

static char *handle_agents(NSDictionary *req) {
    NSString *action = [req[@"action"] isKindOfClass:[NSString class]] ? req[@"action"] : @"";

    if ([action isEqualToString:@"detectHarnesses"]) {
        NSArray<NSArray<NSString *> *> *specs = @[
            @[@"claude", @"Claude Code", @"claude"],
            @[@"codex", @"Codex CLI", @"codex"],
            @[@"goose", @"Goose", @"goose"],
            @[@"pi", @"Pi", @"pi"],
            @[@"gauss", @"Gauss", @"gauss"],
            @[@"shell", @"System Shell", @"zsh"],
        ];
        NSMutableArray *list = [NSMutableArray array];
        for (NSArray<NSString *> *s in specs) {
            NSString *bin = find_executable_in_path(s[2]);
            [list addObject:@{
                @"id": s[0],
                @"name": s[1],
                @"bin": bin ?: (id)[NSNull null],
                @"available": @(bin != nil),
            }];
        }
        return bezel_json_from_obj(@{@"harnesses": list});
    }

    if ([action isEqualToString:@"spawn"]) {
        NSString *sessId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : [[NSUUID UUID] UUIDString];
        NSString *cmd = [req[@"command"] isKindOfClass:[NSString class]] ? req[@"command"] : @"zsh";
        /* Strict allowlist: only known agent CLI names resolved via PATH */
        if (!is_allowed_agent_command(cmd)) {
            return bezel_ipc_error("disallowed agent harness command");
        }
        NSString *bin = find_executable_in_path(cmd);
        if (!bin || ![[NSFileManager defaultManager] isExecutableFileAtPath:bin]) {
            return bezel_ipc_error("agent harness executable not found on PATH");
        }
        NSArray *args = [req[@"args"] isKindOfClass:[NSArray class]] ? req[@"args"] : @[];
        NSString *cwd = [req[@"cwd"] isKindOfClass:[NSString class]] ? req[@"cwd"] : NSHomeDirectory();
        int cols = [req[@"cols"] intValue] > 0 ? [req[@"cols"] intValue] : 100;
        int rows = [req[@"rows"] intValue] > 0 ? [req[@"rows"] intValue] : 28;

        /* Pre-allocate ALL C strings and envp BEFORE forkpty() so the child does zero Obj-C, malloc, or setenv calls */
        char *cBin = strdup(bin.UTF8String);
        char *cCwd = cwd.length > 0 ? strdup(cwd.UTF8String) : NULL;
        NSUInteger argc = 1 + args.count;
        char **argv = calloc(argc + 1, sizeof(char *));
        argv[0] = strdup(cBin);
        for (NSUInteger i = 0; i < args.count; i++) {
            argv[i + 1] = strdup([args[i] description].UTF8String);
        }
        NSMutableDictionary<NSString *, NSString *> *envDict = [NSProcessInfo.processInfo.environment mutableCopy] ?: [NSMutableDictionary dictionary];
        envDict[@"TERM"] = @"xterm-256color";
        NSUInteger envc = envDict.count;
        char **envp = calloc(envc + 1, sizeof(char *));
        NSUInteger ei = 0;
        for (NSString *ek in envDict) {
            NSString *pair = [NSString stringWithFormat:@"%@=%@", ek, envDict[ek]];
            envp[ei++] = strdup(pair.UTF8String);
        }

        struct winsize ws;
        memset(&ws, 0, sizeof(ws));
        ws.ws_col = (unsigned short)cols;
        ws.ws_row = (unsigned short)rows;

        int masterFd = -1;
        pid_t pid = forkpty(&masterFd, NULL, NULL, &ws);
        if (pid < 0) {
            for (NSUInteger i = 0; i < argc; i++) free(argv[i]);
            for (NSUInteger i = 0; i < envc; i++) free(envp[i]);
            free(argv); free(envp); free(cBin); free(cCwd);
            return bezel_ipc_error("forkpty failed");
        }

        if (pid == 0) {
            /* Strictly async-signal-safe child path only */
            if (cCwd && cCwd[0] != '\0') (void)chdir(cCwd);
            execve(cBin, argv, envp);
            _exit(127);
        }

        /* Parent frees pre-allocated argv and envp copies */
        for (NSUInteger i = 0; i < argc; i++) free(argv[i]);
        for (NSUInteger i = 0; i < envc; i++) free(envp[i]);
        free(argv); free(envp); free(cBin); free(cCwd);

        HornetPtySession *ps = calloc(1, sizeof(HornetPtySession));
        ps->master_fd = masterFd;
        ps->pid = pid;
        ps->closed = NO;

        [gStateLock lock];
        gPtySessions[sessId] = [NSValue valueWithPointer:ps];
        [gStateLock unlock];

        dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
            uint8_t buf[4096];
            uint8_t pending[4];
            size_t pendingLen = 0;
            for (;;) {
                if (pendingLen > 0) memcpy(buf, pending, pendingLen);
                ssize_t n = read(masterFd, buf + pendingLen, sizeof(buf) - pendingLen);
                if (n <= 0) break;
                size_t total = pendingLen + (size_t)n;
                size_t tail = incomplete_utf8_tail(buf, total);
                size_t emitLen = total - tail;
                if (tail > 0) memcpy(pending, buf + emitLen, tail);
                pendingLen = tail;
                if (emitLen > 0) {
                    NSString *chunk = [[NSString alloc] initWithBytes:buf length:emitLen encoding:NSUTF8StringEncoding];
                    if (!chunk) {
                        chunk = [[NSString alloc] initWithBytes:buf length:emitLen encoding:NSISOLatin1StringEncoding] ?: @"";
                    }
                    emit_obj(@"hornet:pty:data", @{@"id": sessId, @"data": chunk});
                }
            }
            int status = 0;
            waitpid(pid, &status, 0);
            int code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
            [gStateLock lock];
            NSValue *v = gPtySessions[sessId];
            if (v && v.pointerValue == ps) [gPtySessions removeObjectForKey:sessId];
            ps->closed = YES;
            int fdToClose = ps->master_fd;
            ps->master_fd = -1;
            [gStateLock unlock];
            if (fdToClose >= 0) close(fdToClose);
            free(ps);
            emit_obj(@"hornet:pty:exit", @{@"id": sessId, @"code": @(code)});
        });

        return bezel_json_from_obj(@{@"id": sessId, @"pid": @(pid)});
    }

    if ([action isEqualToString:@"write"]) {
        NSString *sessId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        NSString *dataStr = [req[@"data"] isKindOfClass:[NSString class]] ? req[@"data"] : @"";
        NSData *bytes = [dataStr dataUsingEncoding:NSUTF8StringEncoding];
        int dupFd = -1;
        [gStateLock lock];
        NSValue *v = gPtySessions[sessId];
        HornetPtySession *ps = v ? (HornetPtySession *)v.pointerValue : NULL;
        if (ps && !ps->closed && ps->master_fd >= 0) {
            dupFd = dup(ps->master_fd);
        }
        [gStateLock unlock];
        if (dupFd < 0) return bezel_ipc_error("terminal session not found");
        if (bytes.length > 0) (void)write(dupFd, bytes.bytes, bytes.length);
        close(dupFd);
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"resize"]) {
        NSString *sessId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        int cols = [req[@"cols"] intValue] > 0 ? [req[@"cols"] intValue] : 100;
        int rows = [req[@"rows"] intValue] > 0 ? [req[@"rows"] intValue] : 28;
        [gStateLock lock];
        NSValue *v = gPtySessions[sessId];
        HornetPtySession *ps = v ? (HornetPtySession *)v.pointerValue : NULL;
        if (ps && !ps->closed && ps->master_fd >= 0) {
            struct winsize ws;
            memset(&ws, 0, sizeof(ws));
            ws.ws_col = (unsigned short)cols;
            ws.ws_row = (unsigned short)rows;
            ioctl(ps->master_fd, TIOCSWINSZ, &ws);
        }
        [gStateLock unlock];
        return bezel_dup_str("{\"ok\":true}");
    }

    if ([action isEqualToString:@"kill"]) {
        NSString *sessId = [req[@"id"] isKindOfClass:[NSString class]] ? req[@"id"] : @"";
        pid_t pid = 0;
        [gStateLock lock];
        NSValue *v = gPtySessions[sessId];
        HornetPtySession *ps = v ? (HornetPtySession *)v.pointerValue : NULL;
        if (ps && !ps->closed) pid = ps->pid;
        [gStateLock unlock];
        if (pid > 0) {
            /* SIGHUP + SIGTERM to process group ends interactive zsh cleanly */
            kill(-pid, SIGHUP);
            kill(-pid, SIGTERM);
            kill(pid, SIGHUP);
            kill(pid, SIGTERM);
        }
        return bezel_dup_str("{\"ok\":true}");
    }

    return bezel_ipc_error("unknown agents action");
}

/* ---- Bezel plugin entry points ---- */
int bezel_app_start(void) {
    @autoreleasepool {
        gStateLock = [NSLock new];
        gSockets = [NSMutableDictionary dictionary];
        gPendingDeepLinks = [NSMutableArray array];
        gPtySessions = [NSMutableDictionary dictionary];

        (void)hornet_support_dir();
        tighten_hornet_permissions();

        NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration defaultSessionConfiguration];
        cfg.TLSMinimumSupportedProtocolVersion = tls_protocol_version_TLSv12;
        cfg.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
        cfg.HTTPAdditionalHeaders = @{@"User-Agent": [NSString stringWithFormat:@"Hornet/%@", hornet_app_version()]};
        gSysDelegate = [HornetSystemDelegate new];
        gSession = [NSURLSession sessionWithConfiguration:cfg delegate:gSysDelegate delegateQueue:nil];

        NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
        for (NSUInteger i = 1; i < args.count; i++) {
            NSString *a = args[i];
            if ([a.lowercaseString hasPrefix:@"hornet://"] || [a.lowercaseString hasPrefix:@"buzz://"]) {
                [gPendingDeepLinks addObject:a];
            }
        }

        [[NSAppleEventManager sharedAppleEventManager]
            setEventHandler:gSysDelegate
                andSelector:@selector(handleGetURLEvent:withReplyEvent:)
              forEventClass:kInternetEventClass
                 andEventID:kAEGetURL];

        if ([[NSBundle mainBundle] bundleIdentifier] != nil) {
            [UNUserNotificationCenter currentNotificationCenter].delegate = gSysDelegate;
        }
    }
    return 0;
}

char *bezel_app_ipc(const char *cmd, const char *payload_json) {
    if (!cmd) return NULL;
    @autoreleasepool {
        NSDictionary *req = parse_payload(payload_json);
        if (strcmp(cmd, "native.identity") == 0) return handle_identity(req);
        if (strcmp(cmd, "native.relay") == 0) return handle_relay(req);
        if (strcmp(cmd, "native.media") == 0) return handle_media(req);
        if (strcmp(cmd, "native.shell") == 0) return handle_shell(req);
        if (strcmp(cmd, "native.agents") == 0) return handle_agents(req);
        if (strcmp(cmd, "native.plugins") == 0) return handle_plugins_macos(req);
    }
    return NULL;
}

void bezel_app_shutdown(void) {
    @autoreleasepool {
        tighten_hornet_permissions();
        [gStateLock lock];
        hornet_wipe(gSecretKey, sizeof(gSecretKey));
        hornet_wipe(gPublicKey, sizeof(gPublicKey));
        gHasKey = NO;
        for (NSString *k in gSockets) {
            [gSockets[k] cancelWithCloseCode:NSURLSessionWebSocketCloseCodeGoingAway reason:nil];
        }
        [gSockets removeAllObjects];
        for (NSString *k in gPtySessions) {
            HornetPtySession *ps = (HornetPtySession *)gPtySessions[k].pointerValue;
            if (ps && !ps->closed && ps->pid > 0) {
                kill(-ps->pid, SIGHUP);
                kill(-ps->pid, SIGTERM);
            }
        }
        if (gKeepAwakeActive) {
            IOPMAssertionRelease(gKeepAwakeAssertion);
            gKeepAwakeAssertion = 0;
            gKeepAwakeActive = NO;
        }
        [gStateLock unlock];
        [gSession invalidateAndCancel];
    }
}
