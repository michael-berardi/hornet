/* SPDX-License-Identifier: Apache-2.0 */
#include "hornet_crypto.h"

#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(__APPLE__) && !defined(HORNET_FORCE_PORTABLE_SHA256)
#include <CommonCrypto/CommonDigest.h>
#include <CommonCrypto/CommonHMAC.h>
#include <CommonCrypto/CommonRandom.h>
#endif

/* ========================================================================= */
/* Internal bit / byte / constant-time helpers                               */
/* ========================================================================= */

static inline uint32_t load_be32(const uint8_t p[4]) {
    return ((uint32_t)p[0] << 24) |
           ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8)  |
           ((uint32_t)p[3]);
}

static inline void store_be32(uint8_t p[4], uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)(v);
}

static inline uint32_t load_le32(const uint8_t p[4]) {
    return ((uint32_t)p[0])       |
           ((uint32_t)p[1] << 8)  |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static inline void store_le32(uint8_t p[4], uint32_t v) {
    p[0] = (uint8_t)(v);
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

static inline uint32_t rotl32(uint32_t v, unsigned int n) {
    return (v << n) | (v >> (32u - n));
}

static inline uint32_t ct_is_nonzero_u32(uint32_t v) {
    return (v | (0u - v)) >> 31;
}

static inline uint32_t ct_is_zero_u32(uint32_t v) {
    return 1u ^ ct_is_nonzero_u32(v);
}

int hornet_ct_equal(const uint8_t *a, const uint8_t *b, size_t len) {
    if (len == 0) {
        return 1;
    }
    if (a == NULL || b == NULL) {
        return 0;
    }
    uint32_t diff = 0;
    for (size_t i = 0; i < len; i++) {
        diff |= (uint32_t)(a[i] ^ b[i]);
    }
    return (int)ct_is_zero_u32(diff);
}

void hornet_wipe(void *ptr, size_t len) {
    if (ptr == NULL || len == 0) {
        return;
    }
    volatile uint8_t *p = (volatile uint8_t *)ptr;
    while (len--) {
        *p++ = 0;
    }
}

int hornet_random_bytes(uint8_t *out, size_t len) {
    if (len == 0) {
        return 0;
    }
    if (out == NULL) {
        return -1;
    }
#if defined(__APPLE__) && !defined(HORNET_FORCE_PORTABLE_SHA256)
    if (CCRandomGenerateBytes(out, len) == kCCSuccess) {
        return 0;
    }
    return -1;
#else
    FILE *f = fopen("/dev/urandom", "rb");
    if (f == NULL) {
        return -1;
    }
    size_t got = 0;
    while (got < len) {
        size_t n = fread(out + got, 1, len - got, f);
        if (n == 0) {
            fclose(f);
            hornet_wipe(out, len);
            return -1;
        }
        got += n;
    }
    fclose(f);
    return 0;
#endif
}

/* ========================================================================= */
/* Hex encoding / decoding                                                   */
/* ========================================================================= */

void hornet_hex_encode(const uint8_t *in, size_t len, char *out_hex) {
    static const char HEX[] = "0123456789abcdef";
    if (out_hex == NULL) {
        return;
    }
    for (size_t i = 0; i < len; i++) {
        out_hex[i * 2]     = HEX[in[i] >> 4];
        out_hex[i * 2 + 1] = HEX[in[i] & 0x0Fu];
    }
    out_hex[len * 2] = '\0';
}

static int hex_nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

int hornet_hex_decode(const char *hex, uint8_t *out, size_t out_len) {
    if (hex == NULL || (out == NULL && out_len > 0)) {
        return -1;
    }
    if (strlen(hex) != out_len * 2) {
        return -1;
    }
    for (size_t i = 0; i < out_len; i++) {
        int hi = hex_nibble(hex[i * 2]);
        int lo = hex_nibble(hex[i * 2 + 1]);
        if (hi < 0 || lo < 0) {
            return -1;
        }
        out[i] = (uint8_t)((hi << 4) | lo);
    }
    return 0;
}

/* ========================================================================= */
/* SHA-256 & HMAC-SHA256                                                     */
/* ========================================================================= */

#if defined(__APPLE__) && !defined(HORNET_FORCE_PORTABLE_SHA256)

typedef CC_SHA256_CTX sha256_ctx_t;

static void sha256_init(sha256_ctx_t *ctx) {
    CC_SHA256_Init(ctx);
}

static void sha256_update(sha256_ctx_t *ctx, const uint8_t *data, size_t len) {
    const uint8_t *p = data;
    while (len > 0) {
        CC_LONG chunk = (len > (size_t)UINT32_MAX) ? UINT32_MAX : (CC_LONG)len;
        CC_SHA256_Update(ctx, p, chunk);
        p += chunk;
        len -= chunk;
    }
}

static void sha256_final(sha256_ctx_t *ctx, uint8_t out[32]) {
    CC_SHA256_Final(out, ctx);
}

void hornet_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
    sha256_ctx_t ctx;
    sha256_init(&ctx);
    if (len > 0 && data != NULL) {
        sha256_update(&ctx, data, len);
    }
    sha256_final(&ctx, out);
    hornet_wipe(&ctx, sizeof(ctx));
}

typedef CCHmacContext hmac_ctx_t;

static void hmac_init(hmac_ctx_t *ctx, const uint8_t *key, size_t key_len) {
    CCHmacInit(ctx, kCCHmacAlgSHA256, key, key_len);
}

static void hmac_update(hmac_ctx_t *ctx, const uint8_t *data, size_t len) {
    if (len > 0 && data != NULL) {
        CCHmacUpdate(ctx, data, len);
    }
}

static void hmac_final(hmac_ctx_t *ctx, uint8_t out[32]) {
    CCHmacFinal(ctx, out);
}

void hornet_hmac_sha256(const uint8_t *key, size_t key_len,
                        const uint8_t *msg, size_t msg_len,
                        uint8_t out[32]) {
    hmac_ctx_t ctx;
    hmac_init(&ctx, key, key_len);
    hmac_update(&ctx, msg, msg_len);
    hmac_final(&ctx, out);
    hornet_wipe(&ctx, sizeof(ctx));
}

#else /* Portable FIPS 180-4 SHA-256 & RFC 2104 HMAC-SHA256 */

static inline uint32_t rotr32(uint32_t v, unsigned int n) {
    return (v >> n) | (v << (32u - n));
}

typedef struct {
    uint32_t state[8];
    uint64_t bitlen;
    uint8_t buf[64];
    size_t buf_len;
} sha256_ctx_t;

static const uint32_t SHA256_K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

static void sha256_transform(sha256_ctx_t *ctx, const uint8_t block[64]) {
    uint32_t w[64];
    for (int i = 0; i < 16; i++) {
        w[i] = load_be32(block + i * 4);
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    uint32_t a = ctx->state[0];
    uint32_t b = ctx->state[1];
    uint32_t c = ctx->state[2];
    uint32_t d = ctx->state[3];
    uint32_t e = ctx->state[4];
    uint32_t f = ctx->state[5];
    uint32_t g = ctx->state[6];
    uint32_t h = ctx->state[7];

    for (int i = 0; i < 64; i++) {
        uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t temp1 = h + S1 + ch + SHA256_K[i] + w[i];
        uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t temp2 = S0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    ctx->state[0] += a;
    ctx->state[1] += b;
    ctx->state[2] += c;
    ctx->state[3] += d;
    ctx->state[4] += e;
    ctx->state[5] += f;
    ctx->state[6] += g;
    ctx->state[7] += h;
}

static void sha256_init(sha256_ctx_t *ctx) {
    ctx->state[0] = 0x6a09e667u;
    ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u;
    ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu;
    ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu;
    ctx->state[7] = 0x5be0cd19u;
    ctx->bitlen = 0;
    ctx->buf_len = 0;
}

static void sha256_update(sha256_ctx_t *ctx, const uint8_t *data, size_t len) {
    if (len == 0 || data == NULL) {
        return;
    }
    ctx->bitlen += (uint64_t)len * 8u;
    if (ctx->buf_len > 0) {
        size_t take = 64u - ctx->buf_len;
        if (take > len) {
            take = len;
        }
        memcpy(ctx->buf + ctx->buf_len, data, take);
        ctx->buf_len += take;
        data += take;
        len -= take;
        if (ctx->buf_len == 64u) {
            sha256_transform(ctx, ctx->buf);
            ctx->buf_len = 0;
        }
    }
    while (len >= 64u) {
        sha256_transform(ctx, data);
        data += 64u;
        len -= 64u;
    }
    if (len > 0) {
        memcpy(ctx->buf, data, len);
        ctx->buf_len = len;
    }
}

static void sha256_final(sha256_ctx_t *ctx, uint8_t out[32]) {
    ctx->buf[ctx->buf_len++] = 0x80u;
    if (ctx->buf_len > 56u) {
        memset(ctx->buf + ctx->buf_len, 0, 64u - ctx->buf_len);
        sha256_transform(ctx, ctx->buf);
        ctx->buf_len = 0;
    }
    memset(ctx->buf + ctx->buf_len, 0, 56u - ctx->buf_len);
    for (int i = 0; i < 8; i++) {
        ctx->buf[56 + i] = (uint8_t)(ctx->bitlen >> (56 - i * 8));
    }
    sha256_transform(ctx, ctx->buf);
    for (int i = 0; i < 8; i++) {
        store_be32(out + i * 4, ctx->state[i]);
    }
}

void hornet_sha256(const uint8_t *data, size_t len, uint8_t out[32]) {
    sha256_ctx_t ctx;
    sha256_init(&ctx);
    sha256_update(&ctx, data, len);
    sha256_final(&ctx, out);
    hornet_wipe(&ctx, sizeof(ctx));
}

typedef struct {
    sha256_ctx_t inner;
    uint8_t opad[64];
} hmac_ctx_t;

static void hmac_init(hmac_ctx_t *ctx, const uint8_t *key, size_t key_len) {
    uint8_t kblock[64];
    memset(kblock, 0, sizeof(kblock));
    if (key != NULL && key_len > 0) {
        if (key_len > 64u) {
            hornet_sha256(key, key_len, kblock);
        } else {
            memcpy(kblock, key, key_len);
        }
    }
    uint8_t ipad[64];
    for (size_t i = 0; i < 64u; i++) {
        ipad[i] = kblock[i] ^ 0x36u;
        ctx->opad[i] = kblock[i] ^ 0x5cu;
    }
    sha256_init(&ctx->inner);
    sha256_update(&ctx->inner, ipad, 64u);
    hornet_wipe(kblock, sizeof(kblock));
    hornet_wipe(ipad, sizeof(ipad));
}

static void hmac_update(hmac_ctx_t *ctx, const uint8_t *data, size_t len) {
    sha256_update(&ctx->inner, data, len);
}

static void hmac_final(hmac_ctx_t *ctx, uint8_t out[32]) {
    uint8_t inner_hash[32];
    sha256_final(&ctx->inner, inner_hash);
    sha256_ctx_t outer;
    sha256_init(&outer);
    sha256_update(&outer, ctx->opad, 64u);
    sha256_update(&outer, inner_hash, 32u);
    sha256_final(&outer, out);
    hornet_wipe(inner_hash, sizeof(inner_hash));
    hornet_wipe(&outer, sizeof(outer));
}

void hornet_hmac_sha256(const uint8_t *key, size_t key_len,
                        const uint8_t *msg, size_t msg_len,
                        uint8_t out[32]) {
    hmac_ctx_t ctx;
    hmac_init(&ctx, key, key_len);
    hmac_update(&ctx, msg, msg_len);
    hmac_final(&ctx, out);
    hornet_wipe(&ctx, sizeof(ctx));
}

#endif

/* ========================================================================= */
/* HKDF-SHA256 (RFC 5869)                                                    */
/* ========================================================================= */

void hornet_hkdf_extract(const uint8_t *salt, size_t salt_len,
                         const uint8_t *ikm, size_t ikm_len,
                         uint8_t prk[32]) {
    static const uint8_t ZERO_SALT[32] = {0};
    if (salt == NULL || salt_len == 0) {
        hornet_hmac_sha256(ZERO_SALT, sizeof(ZERO_SALT), ikm, ikm_len, prk);
    } else {
        hornet_hmac_sha256(salt, salt_len, ikm, ikm_len, prk);
    }
}

int hornet_hkdf_expand(const uint8_t prk[32],
                       const uint8_t *info, size_t info_len,
                       uint8_t *okm, size_t okm_len) {
    if (prk == NULL) {
        return -1;
    }
    if (okm_len == 0) {
        return 0;
    }
    if (okm == NULL || okm_len > 255u * 32u) {
        return -1;
    }
    size_t n = (okm_len + 31u) / 32u;
    uint8_t t[32];
    size_t t_len = 0;
    size_t offset = 0;
    hmac_ctx_t hctx;

    for (size_t i = 1; i <= n; i++) {
        uint8_t ctr = (uint8_t)i;
        hmac_init(&hctx, prk, 32u);
        if (t_len > 0) {
            hmac_update(&hctx, t, t_len);
        }
        if (info != NULL && info_len > 0) {
            hmac_update(&hctx, info, info_len);
        }
        hmac_update(&hctx, &ctr, 1u);
        hmac_final(&hctx, t);
        t_len = 32u;

        size_t copy_len = okm_len - offset;
        if (copy_len > 32u) {
            copy_len = 32u;
        }
        memcpy(okm + offset, t, copy_len);
        offset += copy_len;
    }
    hornet_wipe(t, sizeof(t));
    hornet_wipe(&hctx, sizeof(hctx));
    return 0;
}

/* ========================================================================= */
/* secp256k1 Field Arithmetic (mod p = 2^256 - 2^32 - 977, constant-time)    */
/* ========================================================================= */

typedef struct {
    uint32_t d[8]; /* Little-endian 32-bit limbs, canonical [0, p-1] */
} fe_t;

static const uint32_t SECP256K1_P[8] = {
    0xFFFFFC2Fu, 0xFFFFFFFEu, 0xFFFFFFFFu, 0xFFFFFFFFu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu
};

/* p - 2 for Fermat inversion */
static const uint32_t SECP256K1_PM2[8] = {
    0xFFFFFC2Du, 0xFFFFFFFEu, 0xFFFFFFFFu, 0xFFFFFFFFu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu
};

/* (p + 1) / 4 for square root mod p */
static const uint32_t SECP256K1_PP1D4[8] = {
    0xBFFFFF0Cu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu,
    0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0x3FFFFFFFu
};

static const fe_t FE_ZERO = {{ 0, 0, 0, 0, 0, 0, 0, 0 }};
static const fe_t FE_ONE  = {{ 1, 0, 0, 0, 0, 0, 0, 0 }};
static const fe_t FE_B    = {{ 7, 0, 0, 0, 0, 0, 0, 0 }};

static void fe_cmov(fe_t *r, const fe_t *a, uint32_t flag) {
    uint32_t mask = 0u - flag;
    for (int i = 0; i < 8; i++) {
        r->d[i] = (a->d[i] & mask) | (r->d[i] & ~mask);
    }
}

static int fe_is_zero(const fe_t *a) {
    uint32_t v = 0;
    for (int i = 0; i < 8; i++) {
        v |= a->d[i];
    }
    return (int)ct_is_zero_u32(v);
}

static int fe_equal(const fe_t *a, const fe_t *b) {
    uint32_t diff = 0;
    for (int i = 0; i < 8; i++) {
        diff |= (a->d[i] ^ b->d[i]);
    }
    return (int)ct_is_zero_u32(diff);
}

static int fe_from_bytes(fe_t *r, const uint8_t b[32]) {
    for (int i = 0; i < 8; i++) {
        r->d[7 - i] = load_be32(b + i * 4);
    }
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)r->d[i] - (uint64_t)SECP256K1_P[i] - bw;
        bw = (diff >> 63) & 1u;
    }
    /* Return 1 iff r < P (i.e. subtraction borrowed). */
    return (int)bw;
}

static void fe_to_bytes(uint8_t b[32], const fe_t *a) {
    for (int i = 0; i < 8; i++) {
        store_be32(b + i * 4, a->d[7 - i]);
    }
}

static void fe_reduce_once(fe_t *r, uint32_t carry) {
    uint32_t t[8];
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)r->d[i] - (uint64_t)SECP256K1_P[i] - bw;
        t[i] = (uint32_t)diff;
        bw = (diff >> 63) & 1u;
    }
    uint32_t use_t = 0u - (carry | (1u - (uint32_t)bw));
    for (int i = 0; i < 8; i++) {
        r->d[i] = (t[i] & use_t) | (r->d[i] & ~use_t);
    }
}

static void fe_add(fe_t *r, const fe_t *a, const fe_t *b) {
    uint64_t c = 0;
    for (int i = 0; i < 8; i++) {
        c += (uint64_t)a->d[i] + (uint64_t)b->d[i];
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
    fe_reduce_once(r, (uint32_t)c);
}

static void fe_sub(fe_t *r, const fe_t *a, const fe_t *b) {
    uint32_t s[8];
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)a->d[i] - (uint64_t)b->d[i] - bw;
        s[i] = (uint32_t)diff;
        bw = (diff >> 63) & 1u;
    }
    uint32_t mask = 0u - (uint32_t)bw;
    uint64_t c = 0;
    for (int i = 0; i < 8; i++) {
        c += (uint64_t)s[i] + (uint64_t)(SECP256K1_P[i] & mask);
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
}

static void fe_neg(fe_t *r, const fe_t *a) {
    fe_sub(r, &FE_ZERO, a);
}

static void fe_mul_u32(fe_t *r, const fe_t *a, uint32_t k) {
    uint64_t acc = 0;
    uint32_t u[8];
    for (int i = 0; i < 8; i++) {
        acc += (uint64_t)a->d[i] * (uint64_t)k;
        u[i] = (uint32_t)acc;
        acc >>= 32;
    }
    uint64_t hi = acc;
    uint64_t c = (uint64_t)u[0] + hi * 977u;
    r->d[0] = (uint32_t)c;
    c >>= 32;
    c += (uint64_t)u[1] + hi;
    r->d[1] = (uint32_t)c;
    c >>= 32;
    for (int i = 2; i < 8; i++) {
        c += (uint64_t)u[i];
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
    fe_reduce_once(r, (uint32_t)c);
}

static void fe_mul(fe_t *r, const fe_t *a, const fe_t *b) {
    uint32_t t[16];
    memset(t, 0, sizeof(t));
    for (int i = 0; i < 8; i++) {
        uint64_t carry = 0;
        for (int j = 0; j < 8; j++) {
            uint64_t uv = (uint64_t)t[i + j] +
                          (uint64_t)a->d[i] * (uint64_t)b->d[j] +
                          carry;
            t[i + j] = (uint32_t)uv;
            carry = uv >> 32;
        }
        t[i + 8] = (uint32_t)carry;
    }

    /* Pass 1: L + H * (2^32 + 977) */
    uint32_t u[10];
    uint64_t acc = 0;
    for (int i = 0; i < 8; i++) {
        acc += (uint64_t)t[i] + (uint64_t)t[i + 8] * 977u;
        if (i > 0) {
            acc += (uint64_t)t[i + 7];
        }
        u[i] = (uint32_t)acc;
        acc >>= 32;
    }
    acc += (uint64_t)t[15];
    u[8] = (uint32_t)acc;
    u[9] = (uint32_t)(acc >> 32);

    /* Pass 2: u[0..7] + hi * (2^32 + 977) */
    uint64_t hi = ((uint64_t)u[9] << 32) | (uint64_t)u[8];
    uint64_t prod_lo = hi * 977u;
    uint64_t c = (uint64_t)u[0] + (prod_lo & 0xFFFFFFFFu);
    r->d[0] = (uint32_t)c;
    c >>= 32;
    c += (uint64_t)u[1] + (prod_lo >> 32) + (hi & 0xFFFFFFFFu);
    r->d[1] = (uint32_t)c;
    c >>= 32;
    c += (uint64_t)u[2] + (hi >> 32);
    r->d[2] = (uint32_t)c;
    c >>= 32;
    for (int i = 3; i < 8; i++) {
        c += (uint64_t)u[i];
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
    fe_reduce_once(r, (uint32_t)c);
}

static void fe_sqr(fe_t *r, const fe_t *a) {
    fe_mul(r, a, a);
}

/* Constant-time fixed-exponent modular exponentiation mod p */
static void fe_pow_const(fe_t *r, const fe_t *a, const uint32_t exp[8]) {
    fe_t acc = FE_ONE;
    fe_t base = *a;
    for (int i = 7; i >= 0; i--) {
        for (int bit = 31; bit >= 0; bit--) {
            fe_sqr(&acc, &acc);
            if ((exp[i] >> bit) & 1u) {
                fe_mul(&acc, &acc, &base);
            }
        }
    }
    *r = acc;
}

static void fe_inv(fe_t *r, const fe_t *a) {
    fe_pow_const(r, a, SECP256K1_PM2);
}

static int fe_sqrt(fe_t *r, const fe_t *a) {
    fe_t y, chk;
    fe_pow_const(&y, a, SECP256K1_PP1D4);
    fe_sqr(&chk, &y);
    int ok = fe_equal(&chk, a);
    *r = y;
    return ok;
}

/* ========================================================================= */
/* secp256k1 Scalar Arithmetic (mod n, constant-time)                        */
/* ========================================================================= */

typedef struct {
    uint32_t d[8]; /* Little-endian 32-bit limbs, canonical [0, n-1] */
} sc_t;

static const uint32_t SECP256K1_N[8] = {
    0xD0364141u, 0xBFD25E8Cu, 0xAF48A03Bu, 0xBAAEDCE6u,
    0xFFFFFFFEu, 0xFFFFFFFFu, 0xFFFFFFFFu, 0xFFFFFFFFu
};

static const sc_t SC_ZERO = {{ 0, 0, 0, 0, 0, 0, 0, 0 }};

static void sc_cmov(sc_t *r, const sc_t *a, uint32_t flag) {
    uint32_t mask = 0u - flag;
    for (int i = 0; i < 8; i++) {
        r->d[i] = (a->d[i] & mask) | (r->d[i] & ~mask);
    }
}

static int sc_is_zero(const sc_t *a) {
    uint32_t v = 0;
    for (int i = 0; i < 8; i++) {
        v |= a->d[i];
    }
    return (int)ct_is_zero_u32(v);
}

static void sc_reduce_once(sc_t *r, uint32_t carry) {
    uint32_t t[8];
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)r->d[i] - (uint64_t)SECP256K1_N[i] - bw;
        t[i] = (uint32_t)diff;
        bw = (diff >> 63) & 1u;
    }
    uint32_t use_t = 0u - (carry | (1u - (uint32_t)bw));
    for (int i = 0; i < 8; i++) {
        r->d[i] = (t[i] & use_t) | (r->d[i] & ~use_t);
    }
}

/* Parse 32 big-endian bytes; returns 1 iff value < n (may be 0). */
static int sc_from_bytes_lt_n(sc_t *r, const uint8_t b[32]) {
    for (int i = 0; i < 8; i++) {
        r->d[7 - i] = load_be32(b + i * 4);
    }
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)r->d[i] - (uint64_t)SECP256K1_N[i] - bw;
        bw = (diff >> 63) & 1u;
    }
    return (int)bw;
}

/* Parse 32 big-endian bytes and reduce mod n (since 2^256 < 2n, one reduce suffices). */
static void sc_from_bytes_mod_n(sc_t *r, const uint8_t b[32]) {
    for (int i = 0; i < 8; i++) {
        r->d[7 - i] = load_be32(b + i * 4);
    }
    sc_reduce_once(r, 0u);
}

static void sc_to_bytes(uint8_t b[32], const sc_t *a) {
    for (int i = 0; i < 8; i++) {
        store_be32(b + i * 4, a->d[7 - i]);
    }
}

static void sc_add(sc_t *r, const sc_t *a, const sc_t *b) {
    uint64_t c = 0;
    for (int i = 0; i < 8; i++) {
        c += (uint64_t)a->d[i] + (uint64_t)b->d[i];
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
    sc_reduce_once(r, (uint32_t)c);
}

static void sc_sub(sc_t *r, const sc_t *a, const sc_t *b) {
    uint32_t s[8];
    uint64_t bw = 0;
    for (int i = 0; i < 8; i++) {
        uint64_t diff = (uint64_t)a->d[i] - (uint64_t)b->d[i] - bw;
        s[i] = (uint32_t)diff;
        bw = (diff >> 63) & 1u;
    }
    uint32_t mask = 0u - (uint32_t)bw;
    uint64_t c = 0;
    for (int i = 0; i < 8; i++) {
        c += (uint64_t)s[i] + (uint64_t)(SECP256K1_N[i] & mask);
        r->d[i] = (uint32_t)c;
        c >>= 32;
    }
}

static void sc_neg(sc_t *r, const sc_t *a) {
    sc_sub(r, &SC_ZERO, a);
}

/* Constant-time binary double-and-add scalar multiplication mod n */
static void sc_mul(sc_t *r, const sc_t *a, const sc_t *b) {
    sc_t acc = SC_ZERO;
    sc_t tmp;
    sc_t aa = *a;
    sc_t bb = *b;
    for (int i = 7; i >= 0; i--) {
        for (int bit = 31; bit >= 0; bit--) {
            sc_add(&acc, &acc, &acc);
            sc_add(&tmp, &acc, &aa);
            sc_cmov(&acc, &tmp, (bb.d[i] >> bit) & 1u);
        }
    }
    *r = acc;
    hornet_wipe(&acc, sizeof(acc));
    hornet_wipe(&tmp, sizeof(tmp));
    hornet_wipe(&aa, sizeof(aa));
    hornet_wipe(&bb, sizeof(bb));
}

/* ========================================================================= */
/* secp256k1 Group Operations (Complete projective formulas, constant-time)  */
/* ========================================================================= */

typedef struct {
    fe_t x;
    fe_t y;
    fe_t z;
} ge_t;

static const ge_t GE_INF = {
    {{ 0, 0, 0, 0, 0, 0, 0, 0 }},
    {{ 1, 0, 0, 0, 0, 0, 0, 0 }},
    {{ 0, 0, 0, 0, 0, 0, 0, 0 }}
};

static const ge_t GE_G = {
    /* Gx = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798 */
    {{ 0x16F81798u, 0x59F2815Bu, 0x2DCE28D9u, 0x029BFCDBu,
       0xCE870B07u, 0x55A06295u, 0xF9DCBBACu, 0x79BE667Eu }},
    /* Gy = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8 */
    {{ 0xFB10D4B8u, 0x9C47D08Fu, 0xA6855419u, 0xFD17B448u,
       0x0E1108A8u, 0x5DA4FBFCu, 0x26A3C465u, 0x483ADA77u }},
    {{ 1, 0, 0, 0, 0, 0, 0, 0 }}
};

static void ge_cmov(ge_t *r, const ge_t *a, uint32_t flag) {
    fe_cmov(&r->x, &a->x, flag);
    fe_cmov(&r->y, &a->y, flag);
    fe_cmov(&r->z, &a->z, flag);
}

/* Complete addition for a = 0, b = 7 (b3 = 3*b = 21), Renes-Costello-Batina Alg 7 */
static void ge_add(ge_t *r, const ge_t *p, const ge_t *q) {
    fe_t t0, t1, t2, t3, t4, x3, y3, z3;

    fe_mul(&t0, &p->x, &q->x);
    fe_mul(&t1, &p->y, &q->y);
    fe_mul(&t2, &p->z, &q->z);

    fe_add(&t3, &p->x, &p->y);
    fe_add(&t4, &q->x, &q->y);
    fe_mul(&t3, &t3, &t4);
    fe_add(&t4, &t0, &t1);
    fe_sub(&t3, &t3, &t4);

    fe_add(&t4, &p->y, &p->z);
    fe_add(&x3, &q->y, &q->z);
    fe_mul(&t4, &t4, &x3);
    fe_add(&x3, &t1, &t2);
    fe_sub(&t4, &t4, &x3);

    fe_add(&x3, &p->x, &p->z);
    fe_add(&y3, &q->x, &q->z);
    fe_mul(&x3, &x3, &y3);
    fe_add(&y3, &t0, &t2);
    fe_sub(&y3, &x3, &y3);

    fe_add(&x3, &t0, &t0);
    fe_add(&t0, &x3, &t0);
    fe_mul_u32(&t2, &t2, 21u);

    fe_add(&z3, &t1, &t2);
    fe_sub(&t1, &t1, &t2);
    fe_mul_u32(&y3, &y3, 21u);

    fe_mul(&x3, &t4, &y3);
    fe_mul(&t2, &t3, &t1);
    fe_sub(&x3, &t2, &x3);

    fe_mul(&y3, &y3, &t0);
    fe_mul(&t1, &t1, &z3);
    fe_add(&y3, &t1, &y3);

    fe_mul(&t0, &t0, &t3);
    fe_mul(&z3, &z3, &t4);
    fe_add(&z3, &z3, &t0);

    r->x = x3;
    r->y = y3;
    r->z = z3;
}

/* Complete doubling for a = 0, b = 7 (b3 = 21), Renes-Costello-Batina Alg 9 */
static void ge_dbl(ge_t *r, const ge_t *p) {
    fe_t t0, t1, t2, x3, y3, z3;

    fe_sqr(&t0, &p->y);
    fe_add(&z3, &t0, &t0);
    fe_add(&z3, &z3, &z3);
    fe_add(&z3, &z3, &z3);

    fe_mul(&t1, &p->y, &p->z);
    fe_sqr(&t2, &p->z);
    fe_mul_u32(&t2, &t2, 21u);

    fe_mul(&x3, &t2, &z3);
    fe_add(&y3, &t0, &t2);
    fe_mul(&z3, &t1, &z3);

    fe_add(&t1, &t2, &t2);
    fe_add(&t2, &t1, &t2);
    fe_sub(&t0, &t0, &t2);

    fe_mul(&y3, &t0, &y3);
    fe_add(&y3, &x3, &y3);

    fe_mul(&t1, &p->x, &p->y);
    fe_mul(&x3, &t0, &t1);
    fe_add(&x3, &x3, &x3);

    r->x = x3;
    r->y = y3;
    r->z = z3;
}

/* Constant-time 4-bit windowed scalar multiplication */
static void ge_scalarmul_ct(ge_t *r, const sc_t *k, const ge_t *base) {
    ge_t tbl[16];
    tbl[0] = GE_INF;
    tbl[1] = *base;
    for (int i = 2; i < 16; i++) {
        ge_add(&tbl[i], &tbl[i - 1], base);
    }

    ge_t acc = GE_INF;
    ge_t selected;
    for (int limb = 7; limb >= 0; limb--) {
        for (int shift = 28; shift >= 0; shift -= 4) {
            if (!(limb == 7 && shift == 28)) {
                ge_dbl(&acc, &acc);
                ge_dbl(&acc, &acc);
                ge_dbl(&acc, &acc);
                ge_dbl(&acc, &acc);
            }
            uint32_t nibble = (k->d[limb] >> shift) & 0xFu;
            selected = tbl[0];
            for (uint32_t j = 1; j < 16; j++) {
                ge_cmov(&selected, &tbl[j], ct_is_zero_u32(nibble ^ j));
            }
            ge_add(&acc, &acc, &selected);
        }
    }

    *r = acc;
    hornet_wipe(tbl, sizeof(tbl));
    hornet_wipe(&acc, sizeof(acc));
    hornet_wipe(&selected, sizeof(selected));
}

static int ge_to_affine(fe_t *x, fe_t *y, const ge_t *p) {
    if (fe_is_zero(&p->z)) {
        return 0;
    }
    fe_t zinv;
    fe_inv(&zinv, &p->z);
    fe_mul(x, &p->x, &zinv);
    fe_mul(y, &p->y, &zinv);
    hornet_wipe(&zinv, sizeof(zinv));
    return 1;
}

/* BIP-340 lift_x: decode 32-byte x-only pubkey to point with even Y */
static int ge_lift_x(ge_t *out, const uint8_t xbytes[32]) {
    fe_t x, x2, x3, rhs, y, neg_y;
    if (!fe_from_bytes(&x, xbytes)) {
        return 0;
    }
    fe_sqr(&x2, &x);
    fe_mul(&x3, &x2, &x);
    fe_add(&rhs, &x3, &FE_B);
    if (!fe_sqrt(&y, &rhs)) {
        return 0;
    }
    fe_neg(&neg_y, &y);
    fe_cmov(&y, &neg_y, y.d[0] & 1u);
    out->x = x;
    out->y = y;
    out->z = FE_ONE;
    return 1;
}

/* ========================================================================= */
/* BIP-340 Tagged Hash, Keypair, Schnorr Sign & Verify, ECDH                 */
/* ========================================================================= */

static void bip340_tagged_hash_init(sha256_ctx_t *ctx, const char *tag) {
    uint8_t tag_hash[32];
    hornet_sha256((const uint8_t *)tag, strlen(tag), tag_hash);
    sha256_init(ctx);
    sha256_update(ctx, tag_hash, 32u);
    sha256_update(ctx, tag_hash, 32u);
}

int hornet_secp256k1_pubkey(const uint8_t sk[32], uint8_t xonly_pk[32]) {
    if (sk == NULL || xonly_pk == NULL) {
        return -1;
    }
    sc_t d;
    if (!sc_from_bytes_lt_n(&d, sk) || sc_is_zero(&d)) {
        hornet_wipe(&d, sizeof(d));
        return -1;
    }
    ge_t P;
    fe_t px, py;
    ge_scalarmul_ct(&P, &d, &GE_G);
    int ok = ge_to_affine(&px, &py, &P);
    if (ok) {
        fe_to_bytes(xonly_pk, &px);
    }
    hornet_wipe(&d, sizeof(d));
    hornet_wipe(&P, sizeof(P));
    hornet_wipe(&px, sizeof(px));
    hornet_wipe(&py, sizeof(py));
    return ok ? 0 : -1;
}

int hornet_bip340_sign(const uint8_t sk[32], const uint8_t msg32[32],
                       const uint8_t aux_rand32[32], uint8_t sig64[64]) {
    if (sk == NULL || msg32 == NULL || aux_rand32 == NULL || sig64 == NULL) {
        return -1;
    }
    int ret = -1;
    sc_t d_prime, d, neg_d, k_prime, k, neg_k, e, ed, s;
    ge_t P, R;
    fe_t px, py, rx, ry;
    uint8_t pk_bytes[32], d_bytes[32], aux_hash[32], t[32], rand_hash[32];
    uint8_t rx_bytes[32], e_hash[32], s_bytes[32];
    sha256_ctx_t ctx;

    if (!sc_from_bytes_lt_n(&d_prime, sk) || sc_is_zero(&d_prime)) {
        goto cleanup;
    }

    ge_scalarmul_ct(&P, &d_prime, &GE_G);
    if (!ge_to_affine(&px, &py, &P)) {
        goto cleanup;
    }
    fe_to_bytes(pk_bytes, &px);

    /* d = d' if py is even else n - d' */
    d = d_prime;
    sc_neg(&neg_d, &d_prime);
    sc_cmov(&d, &neg_d, py.d[0] & 1u);
    sc_to_bytes(d_bytes, &d);

    /* t = bytes(d) XOR hash_BIP0340/aux(aux_rand32) */
    bip340_tagged_hash_init(&ctx, "BIP0340/aux");
    sha256_update(&ctx, aux_rand32, 32u);
    sha256_final(&ctx, aux_hash);
    for (size_t i = 0; i < 32u; i++) {
        t[i] = d_bytes[i] ^ aux_hash[i];
    }

    /* rand = hash_BIP0340/nonce(t || bytes(P) || m) */
    bip340_tagged_hash_init(&ctx, "BIP0340/nonce");
    sha256_update(&ctx, t, 32u);
    sha256_update(&ctx, pk_bytes, 32u);
    sha256_update(&ctx, msg32, 32u);
    sha256_final(&ctx, rand_hash);

    sc_from_bytes_mod_n(&k_prime, rand_hash);
    if (sc_is_zero(&k_prime)) {
        goto cleanup;
    }

    ge_scalarmul_ct(&R, &k_prime, &GE_G);
    if (!ge_to_affine(&rx, &ry, &R)) {
        goto cleanup;
    }
    fe_to_bytes(rx_bytes, &rx);

    /* k = k' if ry is even else n - k' */
    k = k_prime;
    sc_neg(&neg_k, &k_prime);
    sc_cmov(&k, &neg_k, ry.d[0] & 1u);

    /* e = int(hash_BIP0340/challenge(bytes(R) || bytes(P) || m)) mod n */
    bip340_tagged_hash_init(&ctx, "BIP0340/challenge");
    sha256_update(&ctx, rx_bytes, 32u);
    sha256_update(&ctx, pk_bytes, 32u);
    sha256_update(&ctx, msg32, 32u);
    sha256_final(&ctx, e_hash);
    sc_from_bytes_mod_n(&e, e_hash);

    /* s = (k + e * d) mod n */
    sc_mul(&ed, &e, &d);
    sc_add(&s, &k, &ed);
    sc_to_bytes(s_bytes, &s);

    memcpy(sig64, rx_bytes, 32u);
    memcpy(sig64 + 32u, s_bytes, 32u);

    /* Per BIP-340, verify before returning */
    if (hornet_bip340_verify(pk_bytes, msg32, sig64) != 0) {
        hornet_wipe(sig64, 64u);
        goto cleanup;
    }
    ret = 0;

cleanup:
    hornet_wipe(&d_prime, sizeof(d_prime));
    hornet_wipe(&d, sizeof(d));
    hornet_wipe(&neg_d, sizeof(neg_d));
    hornet_wipe(&k_prime, sizeof(k_prime));
    hornet_wipe(&k, sizeof(k));
    hornet_wipe(&neg_k, sizeof(neg_k));
    hornet_wipe(&e, sizeof(e));
    hornet_wipe(&ed, sizeof(ed));
    hornet_wipe(&s, sizeof(s));
    hornet_wipe(&P, sizeof(P));
    hornet_wipe(&R, sizeof(R));
    hornet_wipe(&px, sizeof(px));
    hornet_wipe(&py, sizeof(py));
    hornet_wipe(&rx, sizeof(rx));
    hornet_wipe(&ry, sizeof(ry));
    hornet_wipe(pk_bytes, sizeof(pk_bytes));
    hornet_wipe(d_bytes, sizeof(d_bytes));
    hornet_wipe(aux_hash, sizeof(aux_hash));
    hornet_wipe(t, sizeof(t));
    hornet_wipe(rand_hash, sizeof(rand_hash));
    hornet_wipe(rx_bytes, sizeof(rx_bytes));
    hornet_wipe(e_hash, sizeof(e_hash));
    hornet_wipe(s_bytes, sizeof(s_bytes));
    hornet_wipe(&ctx, sizeof(ctx));
    return ret;
}

int hornet_bip340_verify(const uint8_t xonly_pk[32], const uint8_t msg32[32],
                         const uint8_t sig64[64]) {
    if (xonly_pk == NULL || msg32 == NULL || sig64 == NULL) {
        return -1;
    }
    ge_t P;
    if (!ge_lift_x(&P, xonly_pk)) {
        return -1;
    }
    fe_t r_fe;
    if (!fe_from_bytes(&r_fe, sig64)) {
        return -1;
    }
    sc_t s;
    if (!sc_from_bytes_lt_n(&s, sig64 + 32u)) {
        return -1;
    }

    uint8_t e_hash[32];
    sha256_ctx_t ctx;
    bip340_tagged_hash_init(&ctx, "BIP0340/challenge");
    sha256_update(&ctx, sig64, 32u);
    sha256_update(&ctx, xonly_pk, 32u);
    sha256_update(&ctx, msg32, 32u);
    sha256_final(&ctx, e_hash);

    sc_t e, neg_e;
    sc_from_bytes_mod_n(&e, e_hash);
    sc_neg(&neg_e, &e);

    /* R = s * G - e * P */
    ge_t sG, neP, R;
    ge_scalarmul_ct(&sG, &s, &GE_G);
    ge_scalarmul_ct(&neP, &neg_e, &P);
    ge_add(&R, &sG, &neP);

    fe_t rx, ry;
    if (!ge_to_affine(&rx, &ry, &R)) {
        return -1;
    }
    if ((ry.d[0] & 1u) != 0u) {
        return -1;
    }
    if (!fe_equal(&rx, &r_fe)) {
        return -1;
    }
    return 0;
}

int hornet_secp256k1_ecdh_x(const uint8_t sk[32], const uint8_t xonly_pk[32],
                            uint8_t shared_x[32]) {
    if (sk == NULL || xonly_pk == NULL || shared_x == NULL) {
        return -1;
    }
    sc_t d;
    if (!sc_from_bytes_lt_n(&d, sk) || sc_is_zero(&d)) {
        hornet_wipe(&d, sizeof(d));
        return -1;
    }
    ge_t P;
    if (!ge_lift_x(&P, xonly_pk)) {
        hornet_wipe(&d, sizeof(d));
        return -1;
    }
    ge_t S;
    fe_t sx, sy;
    ge_scalarmul_ct(&S, &d, &P);
    int ok = ge_to_affine(&sx, &sy, &S);
    if (ok) {
        fe_to_bytes(shared_x, &sx);
    }
    hornet_wipe(&d, sizeof(d));
    hornet_wipe(&P, sizeof(P));
    hornet_wipe(&S, sizeof(S));
    hornet_wipe(&sx, sizeof(sx));
    hornet_wipe(&sy, sizeof(sy));
    return ok ? 0 : -1;
}

/* ========================================================================= */
/* RFC 8439 ChaCha20                                                         */
/* ========================================================================= */

#define CHACHA_QR(a, b, c, d)          \
    do {                               \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 16); \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 12); \
        (a) += (b); (d) ^= (a); (d) = rotl32((d), 8);  \
        (c) += (d); (b) ^= (c); (b) = rotl32((b), 7);  \
    } while (0)

static void chacha20_block(const uint32_t state[16], uint8_t out[64]) {
    uint32_t x[16];
    memcpy(x, state, sizeof(x));

    for (int i = 0; i < 10; i++) {
        /* Column rounds */
        CHACHA_QR(x[0], x[4], x[8],  x[12]);
        CHACHA_QR(x[1], x[5], x[9],  x[13]);
        CHACHA_QR(x[2], x[6], x[10], x[14]);
        CHACHA_QR(x[3], x[7], x[11], x[15]);
        /* Diagonal rounds */
        CHACHA_QR(x[0], x[5], x[10], x[15]);
        CHACHA_QR(x[1], x[6], x[11], x[12]);
        CHACHA_QR(x[2], x[7], x[8],  x[13]);
        CHACHA_QR(x[3], x[4], x[9],  x[14]);
    }

    for (int i = 0; i < 16; i++) {
        store_le32(out + i * 4, x[i] + state[i]);
    }
    hornet_wipe(x, sizeof(x));
}

static void chacha20_xor(const uint8_t key[32], const uint8_t nonce[12],
                         uint32_t counter, const uint8_t *in,
                         uint8_t *out, size_t len) {
    uint32_t state[16];
    state[0] = 0x61707865u;
    state[1] = 0x3320646eu;
    state[2] = 0x79622d32u;
    state[3] = 0x6b206574u;
    for (int i = 0; i < 8; i++) {
        state[4 + i] = load_le32(key + i * 4);
    }
    state[12] = counter;
    state[13] = load_le32(nonce);
    state[14] = load_le32(nonce + 4);
    state[15] = load_le32(nonce + 8);

    uint8_t keystream[64];
    size_t offset = 0;
    while (offset < len) {
        chacha20_block(state, keystream);
        state[12]++;
        size_t chunk = len - offset;
        if (chunk > 64u) {
            chunk = 64u;
        }
        for (size_t i = 0; i < chunk; i++) {
            out[offset + i] = in[offset + i] ^ keystream[i];
        }
        offset += chunk;
    }
    hornet_wipe(state, sizeof(state));
    hornet_wipe(keystream, sizeof(keystream));
}

/* ========================================================================= */
/* Strict Base64 (RFC 4648)                                                  */
/* ========================================================================= */

static char *base64_encode(const uint8_t *in, size_t len) {
    static const char B64[] =
        "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    size_t out_len = ((len + 2u) / 3u) * 4u;
    char *out = (char *)malloc(out_len + 1u);
    if (out == NULL) {
        return NULL;
    }
    size_t j = 0;
    size_t i = 0;
    while (i + 3u <= len) {
        uint32_t v = ((uint32_t)in[i] << 16) |
                     ((uint32_t)in[i + 1] << 8) |
                     ((uint32_t)in[i + 2]);
        out[j++] = B64[(v >> 18) & 0x3Fu];
        out[j++] = B64[(v >> 12) & 0x3Fu];
        out[j++] = B64[(v >> 6)  & 0x3Fu];
        out[j++] = B64[v & 0x3Fu];
        i += 3u;
    }
    size_t rem = len - i;
    if (rem == 1u) {
        uint32_t v = (uint32_t)in[i] << 16;
        out[j++] = B64[(v >> 18) & 0x3Fu];
        out[j++] = B64[(v >> 12) & 0x3Fu];
        out[j++] = '=';
        out[j++] = '=';
    } else if (rem == 2u) {
        uint32_t v = ((uint32_t)in[i] << 16) | ((uint32_t)in[i + 1] << 8);
        out[j++] = B64[(v >> 18) & 0x3Fu];
        out[j++] = B64[(v >> 12) & 0x3Fu];
        out[j++] = B64[(v >> 6)  & 0x3Fu];
        out[j++] = '=';
    }
    out[j] = '\0';
    return out;
}

static int base64_val(unsigned char c) {
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    if (c >= 'a' && c <= 'z') return (int)(c - 'a' + 26);
    if (c >= '0' && c <= '9') return (int)(c - '0' + 52);
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

static uint8_t *base64_decode_strict(const char *in, size_t in_len, size_t *out_len) {
    if (in == NULL || out_len == NULL || in_len == 0 || (in_len % 4u) != 0) {
        return NULL;
    }
    size_t max_out = (in_len / 4u) * 3u;
    uint8_t *out = (uint8_t *)malloc(max_out);
    if (out == NULL) {
        return NULL;
    }
    size_t j = 0;
    for (size_t i = 0; i < in_len; i += 4u) {
        unsigned char c0 = (unsigned char)in[i];
        unsigned char c1 = (unsigned char)in[i + 1];
        unsigned char c2 = (unsigned char)in[i + 2];
        unsigned char c3 = (unsigned char)in[i + 3];

        int v0 = base64_val(c0);
        int v1 = base64_val(c1);
        if (v0 < 0 || v1 < 0) {
            goto fail;
        }
        if (c2 == '=') {
            if (c3 != '=' || i + 4u != in_len) {
                goto fail;
            }
            if ((v1 & 0x0F) != 0) {
                goto fail;
            }
            out[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
        } else if (c3 == '=') {
            if (i + 4u != in_len) {
                goto fail;
            }
            int v2 = base64_val(c2);
            if (v2 < 0 || (v2 & 0x03) != 0) {
                goto fail;
            }
            out[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
            out[j++] = (uint8_t)(((v1 & 0x0F) << 4) | (v2 >> 2));
        } else {
            int v2 = base64_val(c2);
            int v3 = base64_val(c3);
            if (v2 < 0 || v3 < 0) {
                goto fail;
            }
            out[j++] = (uint8_t)((v0 << 2) | (v1 >> 4));
            out[j++] = (uint8_t)(((v1 & 0x0F) << 4) | (v2 >> 2));
            out[j++] = (uint8_t)(((v2 & 0x03) << 6) | v3);
        }
    }
    *out_len = j;
    return out;

fail:
    hornet_wipe(out, max_out);
    free(out);
    return NULL;
}

/* ========================================================================= */
/* NIP-44 v2                                                                 */
/* ========================================================================= */

static size_t nip44_calc_padded_len(size_t unpadded_len) {
    if (unpadded_len < 1u || unpadded_len > 65535u) {
        return 0;
    }
    if (unpadded_len <= 32u) {
        return 32u;
    }
    uint32_t next_power = 1u;
    uint32_t v = (uint32_t)(unpadded_len - 1u);
    while (v >>= 1) {
        next_power <<= 1;
    }
    next_power <<= 1;
    uint32_t chunk = (next_power <= 256u) ? 32u : (next_power / 8u);
    return (size_t)(chunk * (((uint32_t)(unpadded_len - 1u) / chunk) + 1u));
}

static void nip44_hmac_aad(const uint8_t hmac_key[32],
                           const uint8_t nonce[32],
                           const uint8_t *ciphertext, size_t ct_len,
                           uint8_t mac[32]) {
    hmac_ctx_t ctx;
    hmac_init(&ctx, hmac_key, 32u);
    hmac_update(&ctx, nonce, 32u);
    hmac_update(&ctx, ciphertext, ct_len);
    hmac_final(&ctx, mac);
    hornet_wipe(&ctx, sizeof(ctx));
}

int hornet_nip44_conversation_key(const uint8_t sk[32], const uint8_t xonly_pk[32],
                                  uint8_t conv_key[32]) {
    if (sk == NULL || xonly_pk == NULL || conv_key == NULL) {
        return -1;
    }
    uint8_t shared_x[32];
    if (hornet_secp256k1_ecdh_x(sk, xonly_pk, shared_x) != 0) {
        return -1;
    }
    static const uint8_t SALT[8] = { 'n', 'i', 'p', '4', '4', '-', 'v', '2' };
    hornet_hkdf_extract(SALT, sizeof(SALT), shared_x, sizeof(shared_x), conv_key);
    hornet_wipe(shared_x, sizeof(shared_x));
    return 0;
}

char *hornet_nip44_encrypt_with_nonce(const uint8_t conv_key[32],
                                      const uint8_t *plaintext, size_t plaintext_len,
                                      const uint8_t nonce[32]) {
    if (conv_key == NULL || plaintext == NULL || nonce == NULL) {
        return NULL;
    }
    size_t padded_len = nip44_calc_padded_len(plaintext_len);
    if (padded_len == 0) {
        return NULL;
    }

    uint8_t keys[76];
    if (hornet_hkdf_expand(conv_key, nonce, 32u, keys, sizeof(keys)) != 0) {
        hornet_wipe(keys, sizeof(keys));
        return NULL;
    }
    const uint8_t *chacha_key   = keys;
    const uint8_t *chacha_nonce = keys + 32u;
    const uint8_t *hmac_key     = keys + 44u;

    size_t ct_len = 2u + padded_len;
    size_t raw_len = 1u + 32u + ct_len + 32u;
    uint8_t *padded = (uint8_t *)calloc(1u, ct_len);
    uint8_t *raw = (uint8_t *)malloc(raw_len);
    if (padded == NULL || raw == NULL) {
        free(padded);
        free(raw);
        hornet_wipe(keys, sizeof(keys));
        return NULL;
    }

    padded[0] = (uint8_t)((plaintext_len >> 8) & 0xFFu);
    padded[1] = (uint8_t)(plaintext_len & 0xFFu);
    memcpy(padded + 2u, plaintext, plaintext_len);

    raw[0] = 0x02u;
    memcpy(raw + 1u, nonce, 32u);
    chacha20_xor(chacha_key, chacha_nonce, 0u, padded, raw + 33u, ct_len);
    nip44_hmac_aad(hmac_key, nonce, raw + 33u, ct_len, raw + 33u + ct_len);

    char *b64 = base64_encode(raw, raw_len);

    hornet_wipe(padded, ct_len);
    hornet_wipe(raw, raw_len);
    hornet_wipe(keys, sizeof(keys));
    free(padded);
    free(raw);
    return b64;
}

char *hornet_nip44_encrypt(const uint8_t conv_key[32],
                           const uint8_t *plaintext, size_t plaintext_len) {
    uint8_t nonce[32];
    if (hornet_random_bytes(nonce, sizeof(nonce)) != 0) {
        return NULL;
    }
    char *out = hornet_nip44_encrypt_with_nonce(conv_key, plaintext, plaintext_len, nonce);
    hornet_wipe(nonce, sizeof(nonce));
    return out;
}

char *hornet_nip44_decrypt(const uint8_t conv_key[32],
                           const char *payload_b64,
                           size_t *out_len) {
    if (conv_key == NULL || payload_b64 == NULL) {
        return NULL;
    }
    size_t plen = strlen(payload_b64);
    if (plen == 0 || payload_b64[0] == '#') {
        return NULL;
    }
    if (plen < 132u || plen > 87472u) {
        return NULL;
    }

    size_t raw_len = 0;
    uint8_t *raw = base64_decode_strict(payload_b64, plen, &raw_len);
    if (raw == NULL) {
        return NULL;
    }

    uint8_t keys[76];
    uint8_t expected_mac[32];
    uint8_t *padded = NULL;
    char *result = NULL;
    size_t ct_len = 0;

    if (raw_len < 99u || raw_len > 65603u) {
        goto cleanup;
    }
    if (raw[0] != 0x02u) {
        goto cleanup;
    }

    const uint8_t *nonce = raw + 1u;
    const uint8_t *ciphertext = raw + 33u;
    ct_len = raw_len - 65u;
    const uint8_t *mac = raw + raw_len - 32u;

    if (hornet_hkdf_expand(conv_key, nonce, 32u, keys, sizeof(keys)) != 0) {
        goto cleanup;
    }
    const uint8_t *chacha_key   = keys;
    const uint8_t *chacha_nonce = keys + 32u;
    const uint8_t *hmac_key     = keys + 44u;

    nip44_hmac_aad(hmac_key, nonce, ciphertext, ct_len, expected_mac);
    if (!hornet_ct_equal(expected_mac, mac, 32u)) {
        goto cleanup;
    }

    padded = (uint8_t *)malloc(ct_len);
    if (padded == NULL) {
        goto cleanup;
    }
    chacha20_xor(chacha_key, chacha_nonce, 0u, ciphertext, padded, ct_len);

    size_t unpadded_len = ((size_t)padded[0] << 8) | (size_t)padded[1];
    size_t expected_padded = nip44_calc_padded_len(unpadded_len);
    if (expected_padded == 0 || ct_len != 2u + expected_padded) {
        goto cleanup;
    }

    result = (char *)malloc(unpadded_len + 1u);
    if (result == NULL) {
        goto cleanup;
    }
    memcpy(result, padded + 2u, unpadded_len);
    result[unpadded_len] = '\0';
    if (out_len != NULL) {
        *out_len = unpadded_len;
    }

cleanup:
    if (padded != NULL) {
        hornet_wipe(padded, ct_len);
        free(padded);
    }
    hornet_wipe(raw, raw_len);
    free(raw);
    hornet_wipe(keys, sizeof(keys));
    hornet_wipe(expected_mac, sizeof(expected_mac));
    return result;
}

/* ========================================================================= */
/* Bech32 (BIP-173) for 32-byte payloads (nsec1 / npub1)                     */
/* ========================================================================= */

static const char BECH32_CHARSET[] = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";

static uint32_t bech32_polymod_step(uint32_t chk, uint8_t v) {
    static const uint32_t GEN[5] = {
        0x3b6a57b2u, 0x26508e6du, 0x1ea119fau, 0x3d4233ddu, 0x2a1462b3u
    };
    uint32_t b = chk >> 25;
    chk = ((chk & 0x1ffffffu) << 5) ^ (uint32_t)v;
    for (int i = 0; i < 5; i++) {
        if ((b >> i) & 1u) {
            chk ^= GEN[i];
        }
    }
    return chk;
}

static uint32_t bech32_hrp_expand_polymod(const char *hrp, size_t hrp_len) {
    uint32_t chk = 1u;
    for (size_t i = 0; i < hrp_len; i++) {
        chk = bech32_polymod_step(chk, (uint8_t)((unsigned char)hrp[i] >> 5));
    }
    chk = bech32_polymod_step(chk, 0u);
    for (size_t i = 0; i < hrp_len; i++) {
        chk = bech32_polymod_step(chk, (uint8_t)((unsigned char)hrp[i] & 31u));
    }
    return chk;
}

static int bech32_char_val(char c) {
    if (c >= 'A' && c <= 'Z') {
        c = (char)(c - 'A' + 'a');
    }
    for (int i = 0; i < 32; i++) {
        if (BECH32_CHARSET[i] == c) {
            return i;
        }
    }
    return -1;
}

int hornet_bech32_encode32(const char *hrp, const uint8_t data[32],
                           char *out, size_t out_cap) {
    if (hrp == NULL || data == NULL || out == NULL) {
        return -1;
    }
    size_t hrp_len = strlen(hrp);
    /* BIP-173 total length <= 90; 1 ('1') + 52 (data) + 6 (checksum) = 59 */
    if (hrp_len < 1u || hrp_len > 31u) {
        return -1;
    }
    if (out_cap < hrp_len + 60u) {
        return -1;
    }
    for (size_t i = 0; i < hrp_len; i++) {
        unsigned char c = (unsigned char)hrp[i];
        if (c < 33u || c > 126u || (c >= 'A' && c <= 'Z')) {
            return -1;
        }
    }

    /* Convert 32 bytes (256 bits) -> 52 x 5-bit groups (padded with 4 zero bits) */
    uint8_t data5[52];
    uint32_t acc = 0;
    int bits = 0;
    size_t idx = 0;
    for (size_t i = 0; i < 32u; i++) {
        acc = (acc << 8) | (uint32_t)data[i];
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            data5[idx++] = (uint8_t)((acc >> bits) & 31u);
        }
    }
    if (bits > 0) {
        data5[idx++] = (uint8_t)((acc << (5 - bits)) & 31u);
    }

    uint32_t chk = bech32_hrp_expand_polymod(hrp, hrp_len);
    for (size_t i = 0; i < 52u; i++) {
        chk = bech32_polymod_step(chk, data5[i]);
    }
    for (int i = 0; i < 6; i++) {
        chk = bech32_polymod_step(chk, 0u);
    }
    chk ^= 1u; /* BIP-173 Bech32 constant */

    memcpy(out, hrp, hrp_len);
    out[hrp_len] = '1';
    for (size_t i = 0; i < 52u; i++) {
        out[hrp_len + 1u + i] = BECH32_CHARSET[data5[i]];
    }
    for (int i = 0; i < 6; i++) {
        out[hrp_len + 53u + (size_t)i] = BECH32_CHARSET[(chk >> (5 * (5 - i))) & 31u];
    }
    out[hrp_len + 59u] = '\0';

    hornet_wipe(data5, sizeof(data5));
    return 0;
}

int hornet_bech32_decode32(const char *str, char *hrp_out, size_t hrp_cap,
                           uint8_t data_out[32]) {
    if (str == NULL || hrp_out == NULL || data_out == NULL) {
        return -1;
    }
    size_t len = strlen(str);
    if (len < 60u || len > 90u) {
        return -1;
    }

    int has_lower = 0;
    int has_upper = 0;
    size_t sep = 0;
    int found_sep = 0;
    for (size_t i = 0; i < len; i++) {
        unsigned char c = (unsigned char)str[i];
        if (c < 33u || c > 126u) {
            return -1;
        }
        if (c >= 'a' && c <= 'z') has_lower = 1;
        if (c >= 'A' && c <= 'Z') has_upper = 1;
        if (c == '1') {
            sep = i;
            found_sep = 1;
        }
    }
    if ((has_lower && has_upper) || !found_sep || sep < 1u) {
        return -1;
    }
    if (len - sep - 1u != 58u) {
        return -1;
    }
    if (sep + 1u > hrp_cap) {
        return -1;
    }

    char hrp_tmp[32];
    if (sep >= sizeof(hrp_tmp)) {
        return -1;
    }
    for (size_t i = 0; i < sep; i++) {
        char c = str[i];
        if (c >= 'A' && c <= 'Z') {
            c = (char)(c - 'A' + 'a');
        }
        hrp_tmp[i] = c;
    }
    hrp_tmp[sep] = '\0';

    uint8_t vals[58];
    uint32_t chk = bech32_hrp_expand_polymod(hrp_tmp, sep);
    for (size_t i = 0; i < 58u; i++) {
        int v = bech32_char_val(str[sep + 1u + i]);
        if (v < 0) {
            hornet_wipe(vals, sizeof(vals));
            return -1;
        }
        vals[i] = (uint8_t)v;
        chk = bech32_polymod_step(chk, vals[i]);
    }
    if (chk != 1u) {
        hornet_wipe(vals, sizeof(vals));
        return -1;
    }

    /* Convert 52 x 5-bit groups -> 32 bytes, checking zero padding */
    uint8_t out_tmp[32];
    uint32_t acc = 0;
    int bits = 0;
    size_t out_idx = 0;
    for (size_t i = 0; i < 52u; i++) {
        acc = (acc << 5) | (uint32_t)vals[i];
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            if (out_idx >= 32u) {
                hornet_wipe(vals, sizeof(vals));
                hornet_wipe(out_tmp, sizeof(out_tmp));
                return -1;
            }
            out_tmp[out_idx++] = (uint8_t)((acc >> bits) & 0xFFu);
        }
    }
    if (out_idx != 32u || bits >= 5 || ((acc & ((1u << bits) - 1u)) != 0u)) {
        hornet_wipe(vals, sizeof(vals));
        hornet_wipe(out_tmp, sizeof(out_tmp));
        return -1;
    }

    memcpy(hrp_out, hrp_tmp, sep + 1u);
    memcpy(data_out, out_tmp, 32u);
    hornet_wipe(vals, sizeof(vals));
    hornet_wipe(out_tmp, sizeof(out_tmp));
    return 0;
}
