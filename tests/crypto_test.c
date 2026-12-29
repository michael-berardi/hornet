/* SPDX-License-Identifier: Apache-2.0 */
#include "../native/hornet_crypto.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int g_failures = 0;

#define CHECK(cond, msg)                                                     \
    do {                                                                     \
        if (!(cond)) {                                                       \
            fprintf(stderr, "FAIL [%s:%d]: %s\n", __FILE__, __LINE__, msg);  \
            g_failures++;                                                    \
        }                                                                    \
    } while (0)

static char *dup_str(const char *s) {
    size_t n = strlen(s) + 1u;
    char *p = (char *)malloc(n);
    if (p != NULL) memcpy(p, s, n);
    return p;
}

static void must_hex(const char *hex, uint8_t *out, size_t len) {
    int rc = hornet_hex_decode(hex, out, len);
    if (rc != 0) {
        fprintf(stderr, "FATAL: bad test hex %s\n", hex);
        exit(2);
    }
}

static void check_hex_eq(const uint8_t *got, size_t len, const char *expected_hex, const char *label) {
    char *got_hex = (char *)malloc(len * 2u + 1u);
    CHECK(got_hex != NULL, "malloc");
    if (got_hex == NULL) return;
    hornet_hex_encode(got, len, got_hex);

    uint8_t *exp = (uint8_t *)malloc(len);
    CHECK(exp != NULL, "malloc");
    if (exp == NULL) {
        free(got_hex);
        return;
    }
    must_hex(expected_hex, exp, len);
    if (memcmp(got, exp, len) != 0) {
        fprintf(stderr, "FAIL [%s]:\n  got: %s\n  exp: %s\n", label, got_hex, expected_hex);
        g_failures++;
    }
    free(got_hex);
    free(exp);
}

static void test_sha256_hmac_hkdf(void) {
    uint8_t digest[32];

    /* SHA-256("") */
    hornet_sha256((const uint8_t *)"", 0, digest);
    check_hex_eq(digest, 32,
                 "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
                 "sha256 empty");

    /* SHA-256("abc") */
    hornet_sha256((const uint8_t *)"abc", 3, digest);
    check_hex_eq(digest, 32,
                 "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                 "sha256 abc");

    /* SHA-256 multi-block (112 bytes) */
    const char *mb = "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmno"
                     "ijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu";
    hornet_sha256((const uint8_t *)mb, strlen(mb), digest);
    check_hex_eq(digest, 32,
                 "cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1",
                 "sha256 multi-block");

    /* RFC 4231 Test Case 2: key = "Jefe", data = "what do ya want for nothing?" */
    uint8_t mac[32];
    const char *msg2 = "what do ya want for nothing?";
    hornet_hmac_sha256((const uint8_t *)"Jefe", 4, (const uint8_t *)msg2, strlen(msg2), mac);
    check_hex_eq(mac, 32,
                 "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
                 "hmac-sha256 rfc4231 tc2");

    /* RFC 5869 Test Case 1 */
    uint8_t ikm[22], salt[13], info[10], prk[32], okm[42];
    must_hex("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b", ikm, sizeof(ikm));
    must_hex("000102030405060708090a0b0c", salt, sizeof(salt));
    must_hex("f0f1f2f3f4f5f6f7f8f9", info, sizeof(info));
    hornet_hkdf_extract(salt, sizeof(salt), ikm, sizeof(ikm), prk);
    check_hex_eq(prk, 32,
                 "077709362c2e32df0ddc3f0dc47bba6390b6c73bb50f9c3122ec844ad7c2b3e5",
                 "hkdf rfc5869 tc1 prk");
    CHECK(hornet_hkdf_expand(prk, info, sizeof(info), okm, sizeof(okm)) == 0, "hkdf expand ok");
    check_hex_eq(okm, 42,
                 "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf"
                 "34007208d5b887185865",
                 "hkdf rfc5869 tc1 okm");
    CHECK(hornet_hkdf_expand(prk, info, sizeof(info), okm, 255u * 32u + 1u) != 0,
          "hkdf expand rejects >255*32");
}

static void test_helpers(void) {
    uint8_t a[16] = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
    uint8_t b[16] = {1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16};
    CHECK(hornet_ct_equal(a, b, 16) == 1, "ct_equal identical");
    b[15] ^= 0x80u;
    CHECK(hornet_ct_equal(a, b, 16) == 0, "ct_equal diff high bit");
    b[15] ^= 0x80u;
    b[0] ^= 0x01u;
    CHECK(hornet_ct_equal(a, b, 16) == 0, "ct_equal diff low bit");

    hornet_wipe(a, sizeof(a));
    uint8_t zeros[16] = {0};
    CHECK(memcmp(a, zeros, sizeof(a)) == 0, "wipe zeros buffer");

    uint8_t r1[32], r2[32];
    CHECK(hornet_random_bytes(r1, sizeof(r1)) == 0, "random_bytes 1");
    CHECK(hornet_random_bytes(r2, sizeof(r2)) == 0, "random_bytes 2");
    CHECK(memcmp(r1, r2, sizeof(r1)) != 0, "random_bytes distinct");

    uint8_t tmp[4];
    CHECK(hornet_hex_decode("deadbeef", tmp, 4) == 0, "hex decode lower");
    CHECK(hornet_hex_decode("DEADBEEF", tmp, 4) == 0, "hex decode upper");
    CHECK(hornet_hex_decode("deadbee", tmp, 4) != 0, "hex decode short");
    CHECK(hornet_hex_decode("deadbeeg", tmp, 4) != 0, "hex decode invalid char");
}

typedef struct {
    const char *name;
    const char *sk;
    const char *pk;
    const char *aux;
    const char *msg;
    const char *sig;
} bip340_vec_t;

static void test_bip340_vectors(void) {
    /* Official BIP-340 Schnorr test vectors 0, 1, 2, 3 */
    static const bip340_vec_t VECS[4] = {
        {
            "BIP-340 vector 0",
            "0000000000000000000000000000000000000000000000000000000000000003",
            "F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9",
            "0000000000000000000000000000000000000000000000000000000000000000",
            "0000000000000000000000000000000000000000000000000000000000000000",
            "E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA8215"
            "25F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0"
        },
        {
            "BIP-340 vector 1",
            "B7E151628AED2A6ABF7158809CF4F3C762E7160F38B4DA56A784D9045190CFEF",
            "DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659",
            "0000000000000000000000000000000000000000000000000000000000000001",
            "243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89",
            "6896BD60EEAE296DB48A229FF71DFE071BDE413E6D43F917DC8DCF8C78DE3341"
            "8906D11AC976ABCCB20B091292BFF4EA897EFCB639EA871CFA95F6DE339E4B0A"
        },
        {
            "BIP-340 vector 2",
            "C90FDAA22168C234C4C6628B80DC1CD129024E088A67CC74020BBEA63B14E5C9",
            "DD308AFEC5777E13121FA72B9CC1B7CC0139715309B086C960E18FD969774EB8",
            "C87AA53824B4D7AE2EB035A2B5BBBCCC080E76CDC6D1692C4B0B62D798E6D906",
            "7E2D58D8B3BCDF1ABADEC7829054F90DDA9805AAB56C77333024B9D0A508B75C",
            "5831AAEED7B44BB74E5EAB94BA9D4294C49BCF2A60728D8B4C200F50DD313C1B"
            "AB745879A5AD954A72C45A91C3A51D3C7ADEA98D82F8481E0E1E03674A6F3FB7"
        },
        {
            "BIP-340 vector 3",
            "0B432B2677937381AEF05BB02A66ECD012773062CF3FA2549E44F58ED2401710",
            "25D1DFF95105F5253C4022F628A996AD3A0D95FBF21D468A1B33F8C160D8F517",
            "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
            "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF",
            "7EB0509757E246F19449885651611CB965ECC1A187DD51B64FDA1EDC9637D5EC"
            "97582B9CB13DB3933705B32BA982AF5AF25FD78881EBB32771FC5922EFC66EA3"
        }
    };

    for (size_t i = 0; i < 4; i++) {
        uint8_t sk[32], pk[32], aux[32], msg[32], sig[64];
        must_hex(VECS[i].sk, sk, 32);
        must_hex(VECS[i].aux, aux, 32);
        must_hex(VECS[i].msg, msg, 32);

        CHECK(hornet_secp256k1_pubkey(sk, pk) == 0, VECS[i].name);
        check_hex_eq(pk, 32, VECS[i].pk, VECS[i].name);

        CHECK(hornet_bip340_sign(sk, msg, aux, sig) == 0, VECS[i].name);
        check_hex_eq(sig, 64, VECS[i].sig, VECS[i].name);

        CHECK(hornet_bip340_verify(pk, msg, sig) == 0, VECS[i].name);

        /* Mutated sig / msg / pk must fail verification */
        uint8_t bad_sig[64];
        memcpy(bad_sig, sig, 64);
        bad_sig[0] ^= 0x01u;
        CHECK(hornet_bip340_verify(pk, msg, bad_sig) != 0, "reject mutated sig r");

        memcpy(bad_sig, sig, 64);
        bad_sig[63] ^= 0x01u;
        CHECK(hornet_bip340_verify(pk, msg, bad_sig) != 0, "reject mutated sig s");

        uint8_t bad_msg[32];
        memcpy(bad_msg, msg, 32);
        bad_msg[15] ^= 0x80u;
        CHECK(hornet_bip340_verify(pk, bad_msg, sig) != 0, "reject mutated msg");

        uint8_t bad_pk[32];
        memcpy(bad_pk, pk, 32);
        bad_pk[31] ^= 0x01u;
        CHECK(hornet_bip340_verify(bad_pk, msg, sig) != 0, "reject mutated pk");
    }

    /* Official BIP-340 invalid verification vectors (negated R, r >= p, s >= n, pk >= p) */
    {
        uint8_t pk[32], msg[32], sig[64];
        /* Vector 5 (index 5 in BIP-340): public key not on curve */
        must_hex("EEFDEA4CDB677750A420FEE807EACF21EB9898AE79B9768766E4FAA04A2D4A34", pk, 32);
        must_hex("243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89", msg, 32);
        must_hex("6CFF5C3BA86C69EA4B7376F31A9BCB4F74C1976089B2D9963DA2E5543E177769"
                 "69E89B4C5564D00349106B8497785DD7D1D713A8AE82B32FA79D5F7FC407D39B", sig, 64);
        CHECK(hornet_bip340_verify(pk, msg, sig) != 0, "bip340 reject pk not on curve");

        /* Vector 6: has_even_y(R) is false */
        must_hex("DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659", pk, 32);
        must_hex("243F6A8885A308D313198A2E03707344A4093822299F31D0082EFA98EC4E6C89", msg, 32);
        must_hex("FFF97BD5755EEEA420453A14355235D382F6472F8568A18B2F057A1460297556"
                 "3CC27944640BBC606ABECE6A6487B5DA2562B557793127CCEBA8D8AF0A000000", sig, 64);
        CHECK(hornet_bip340_verify(pk, msg, sig) != 0, "bip340 reject odd R.y");

        /* Vector 11: r == p (r >= p) */
        must_hex("DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659", pk, 32);
        must_hex("4DF3C3F68FCC83B27E9D42C90431A72499F17875C81A599B566C9889B9696703", msg, 32);
        must_hex("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F"
                 "521750B900D42F00000000000000000000000000000000000000000000000000", sig, 64);
        CHECK(hornet_bip340_verify(pk, msg, sig) != 0, "bip340 reject r == p");

        /* Vector 12: s == n (s >= n) */
        must_hex("DFF1D77F2A671C5F36183726DB2341BE58FEAE1DA2DECED843240F7B502BA659", pk, 32);
        must_hex("4DF3C3F68FCC83B27E9D42C90431A72499F17875C81A599B566C9889B9696703", msg, 32);
        must_hex("0000000000000000000000000000000000000000000000000000000000000001"
                 "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", sig, 64);
        CHECK(hornet_bip340_verify(pk, msg, sig) != 0, "bip340 reject s == n");

        /* Invalid private keys: 0 and n */
        uint8_t zero_sk[32] = {0};
        uint8_t n_sk[32];
        must_hex("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141", n_sk, 32);
        CHECK(hornet_secp256k1_pubkey(zero_sk, pk) != 0, "reject zero sk");
        CHECK(hornet_secp256k1_pubkey(n_sk, pk) != 0, "reject sk == n");
        CHECK(hornet_bip340_sign(zero_sk, msg, zero_sk, sig) != 0, "reject sign zero sk");
        CHECK(hornet_bip340_sign(n_sk, msg, zero_sk, sig) != 0, "reject sign sk == n");
    }
}

static size_t b64_decoded_len(const char *b64) {
    size_t n = strlen(b64);
    size_t pad = 0;
    if (n >= 1 && b64[n - 1] == '=') pad++;
    if (n >= 2 && b64[n - 2] == '=') pad++;
    return (n / 4u) * 3u - pad;
}

static void test_nip44_v2(void) {
    /* Official NIP-44 v2 conversation_key vector */
    uint8_t sk1[32], sk2[32], pk1[32], pk2[32], conv12[32], conv21[32];
    must_hex("0000000000000000000000000000000000000000000000000000000000000001", sk1, 32);
    must_hex("0000000000000000000000000000000000000000000000000000000000000002", sk2, 32);
    CHECK(hornet_secp256k1_pubkey(sk1, pk1) == 0, "pk1");
    CHECK(hornet_secp256k1_pubkey(sk2, pk2) == 0, "pk2");
    check_hex_eq(pk1, 32, "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798", "pk1 == Gx");
    check_hex_eq(pk2, 32, "c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5", "pk2 == 2Gx");

    CHECK(hornet_nip44_conversation_key(sk1, pk2, conv12) == 0, "conv12");
    CHECK(hornet_nip44_conversation_key(sk2, pk1, conv21) == 0, "conv21");
    CHECK(hornet_ct_equal(conv12, conv21, 32) == 1, "ECDH symmetry conv12 == conv21");
    check_hex_eq(conv12, 32,
                 "c41c775356fd92eadc63ff5a0dc1da211b268cbea22316767095b2871ea1412d",
                 "nip44 official conversation_key vector 0");

    /* Official NIP-44 v2 encrypt/decrypt vectors */
    uint8_t nonce1[32], nonce2[32];
    must_hex("0000000000000000000000000000000000000000000000000000000000000001", nonce1, 32);
    must_hex("0000000000000000000000000000000000000000000000000000000000000002", nonce2, 32);

    const char *exp_v0 =
        "AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABee0G5VSK0/9YypIObAtDKfYEAjD35uVkHyB0F4DwrcNaCXlCWZKaArsGrY6M9wnuTMxWfp1RTN9Xga8no+kF5Vsb";
    char *enc0 = hornet_nip44_encrypt_with_nonce(conv12, (const uint8_t *)"a", 1, nonce1);
    CHECK(enc0 != NULL, "nip44 encrypt v0");
    if (enc0 != NULL) {
        CHECK(strcmp(enc0, exp_v0) == 0, "nip44 official vector 0 exact match");
        size_t out_len = 0;
        char *dec0 = hornet_nip44_decrypt(conv21, enc0, &out_len);
        CHECK(dec0 != NULL && out_len == 1 && strcmp(dec0, "a") == 0, "nip44 decrypt v0");
        free(dec0);
        free(enc0);
    }

    const char *exp_v1 =
        "AgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACG7Zbfuc1sVsi/sPWCODvNQXB1yVFNAQw6vFvCHZuQz2/OBuWmVHeBn3H07Y2dzZoH5s5gf4/Z5HtRLAaz5Pu2Ks+";
    char *enc1 = hornet_nip44_encrypt_with_nonce(conv12, (const uint8_t *)"abc", 3, nonce2);
    CHECK(enc1 != NULL, "nip44 encrypt v1");
    if (enc1 != NULL) {
        CHECK(strcmp(enc1, exp_v1) == 0, "nip44 official vector 1 exact match");
        size_t out_len = 0;
        char *dec1 = hornet_nip44_decrypt(conv21, enc1, &out_len);
        CHECK(dec1 != NULL && out_len == 3 && strcmp(dec1, "abc") == 0, "nip44 decrypt v1");
        free(dec1);
        free(enc1);
    }

    /* Cross-verified multi-block keypair & payload */
    uint8_t sk3[32], sk4[32], pk4[32], conv34[32], nonce3[32];
    must_hex("5c0c523f52a5b6fad39ed2403092df8cebc36318b39383bca6c00808626fab3a", sk3, 32);
    must_hex("4b22aa260e4acb7021e32f38a6cdf4b673c6a277755bfce287e370c924dc936d", sk4, 32);
    must_hex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20", nonce3, 32);
    CHECK(hornet_secp256k1_pubkey(sk4, pk4) == 0, "pk4");
    CHECK(hornet_nip44_conversation_key(sk3, pk4, conv34) == 0, "conv34");
    check_hex_eq(conv34, 32,
                 "3e2b52a63be47d34fe0a80e34e73d436d6963bc8f39827f327057a9986c20a45",
                 "nip44 conv34 cross-check");
    const char *msg3 = "hello from hornet nip44 v2 cross-check with multi-block payload!";
    const char *exp_v2 =
        "AgECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gR/53Cc67HQZR7W685sG6p9RunfldmOiin5mwlOuu1DuPvwivW3PIMpT6ER5LSQIB7AXVv0L4/8dhEo7ZiRl35c0TZ4a4yJ2QKqXqzeH+1hYYwiuodZEAIa2Lz3LeTPsqC8k=";
    char *enc2 = hornet_nip44_encrypt_with_nonce(conv34, (const uint8_t *)msg3, strlen(msg3), nonce3);
    CHECK(enc2 != NULL && strcmp(enc2, exp_v2) == 0, "nip44 multi-block cross-check");
    if (enc2 != NULL) {
        size_t out_len = 0;
        char *dec2 = hornet_nip44_decrypt(conv34, enc2, &out_len);
        CHECK(dec2 != NULL && out_len == strlen(msg3) && strcmp(dec2, msg3) == 0, "nip44 decrypt v2");
        free(dec2);
        free(enc2);
    }

    /* Official NIP-44 v2 calc_padded_len boundary verification (1..65535) */
    static const struct { size_t in_len; size_t padded_len; } PAD_VECS[] = {
        { 1, 32 }, { 16, 32 }, { 32, 32 },
        { 33, 64 }, { 37, 64 }, { 64, 64 },
        { 65, 96 }, { 96, 96 }, { 97, 128 },
        { 128, 128 }, { 129, 160 }, { 256, 256 },
        { 257, 320 }, { 320, 320 }, { 321, 384 },
        { 512, 512 }, { 513, 640 }, { 1024, 1024 },
        { 1025, 1280 }, { 4096, 4096 }, { 4097, 5120 },
        { 65535, 65536 }
    };
    uint8_t *buf = (uint8_t *)malloc(65536u);
    CHECK(buf != NULL, "malloc 65536");
    if (buf != NULL) {
        for (size_t i = 0; i < 65536u; i++) {
            buf[i] = (uint8_t)((i * 131u + 17u) & 0xFFu);
        }
        for (size_t i = 0; i < sizeof(PAD_VECS) / sizeof(PAD_VECS[0]); i++) {
            size_t len = PAD_VECS[i].in_len;
            char *ct = hornet_nip44_encrypt(conv12, buf, len);
            CHECK(ct != NULL, "nip44 pad boundary encrypt");
            if (ct != NULL) {
                /* raw len = 1 (ver) + 32 (nonce) + 2 (len) + padded_len + 32 (mac) = 67 + padded_len */
                CHECK(b64_decoded_len(ct) == 67u + PAD_VECS[i].padded_len, "nip44 calc_padded_len exact");
                size_t dlen = 0;
                char *pt = hornet_nip44_decrypt(conv21, ct, &dlen);
                CHECK(pt != NULL && dlen == len && memcmp(pt, buf, len) == 0, "nip44 boundary roundtrip");
                free(pt);
                free(ct);
            }
        }
        /* Reject invalid plaintext lengths (0 and 65536) */
        CHECK(hornet_nip44_encrypt(conv12, buf, 0) == NULL, "nip44 reject len 0");
        CHECK(hornet_nip44_encrypt(conv12, buf, 65536) == NULL, "nip44 reject len 65536");
        free(buf);
    }

    /* Tamper & malformed payload rejection */
    {
        size_t dlen = 0;
        /* Wrong conversation key */
        CHECK(hornet_nip44_decrypt(conv34, exp_v0, &dlen) == NULL, "nip44 reject wrong key");

        /* Tampered MAC (last char) */
        char *tampered = dup_str(exp_v0);
        CHECK(tampered != NULL, "strdup");
        if (tampered != NULL) {
            tampered[strlen(tampered) - 1] = (tampered[strlen(tampered) - 1] == 'b') ? 'c' : 'b';
            CHECK(hornet_nip44_decrypt(conv21, tampered, &dlen) == NULL, "nip44 reject tampered MAC");
            free(tampered);
        }

        /* Tampered ciphertext (middle byte) */
        tampered = dup_str(exp_v0);
        if (tampered != NULL) {
            tampered[60] = (tampered[60] == 'A') ? 'B' : 'A';
            CHECK(hornet_nip44_decrypt(conv21, tampered, &dlen) == NULL, "nip44 reject tampered ciphertext");
            free(tampered);
        }

        /* Tampered nonce */
        tampered = dup_str(exp_v0);
        if (tampered != NULL) {
            tampered[10] = 'B';
            CHECK(hornet_nip44_decrypt(conv21, tampered, &dlen) == NULL, "nip44 reject tampered nonce");
            free(tampered);
        }

        /* Unsupported version byte (0x01 -> 'AQ...' instead of 'Ag...') and '#' prefix */
        tampered = dup_str(exp_v0);
        if (tampered != NULL) {
            tampered[1] = 'Q';
            CHECK(hornet_nip44_decrypt(conv21, tampered, &dlen) == NULL, "nip44 reject version 1");
            tampered[0] = '#';
            CHECK(hornet_nip44_decrypt(conv21, tampered, &dlen) == NULL, "nip44 reject # prefix");
            free(tampered);
        }

        /* Non-canonical base64 padding bits (exp_v2 ends with "8k=", 'k'=36=0b100100; 'l'=37=0b100101 has non-zero pad bit!) */
        tampered = dup_str(exp_v2);
        if (tampered != NULL) {
            size_t n = strlen(tampered);
            CHECK(tampered[n - 1] == '=' && tampered[n - 2] == 'k', "exp_v2 ends with k=");
            tampered[n - 2] = 'l';
            CHECK(hornet_nip44_decrypt(conv34, tampered, &dlen) == NULL, "nip44 reject non-canonical b64");
            free(tampered);
        }

        /* Too short / invalid base64 chars */
        CHECK(hornet_nip44_decrypt(conv21, "Ag==", &dlen) == NULL, "nip44 reject too short");
        CHECK(hornet_nip44_decrypt(conv21, "", &dlen) == NULL, "nip44 reject empty");
    }
}

static void test_bech32(void) {
    /* Official NIP-19 test vectors */
    uint8_t pk[32], sk[32], dec[32];
    char out[128], hrp[32];

    must_hex("3bf0c63fcb93463407af97a5e5ee64fa883d107ef9e558472c4eb9aaaefa459d", pk, 32);
    const char *exp_npub = "npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
    CHECK(hornet_bech32_encode32("npub", pk, out, sizeof(out)) == 0, "encode npub");
    CHECK(strcmp(out, exp_npub) == 0, "nip19 official npub vector");
    CHECK(hornet_bech32_decode32(exp_npub, hrp, sizeof(hrp), dec) == 0, "decode npub");
    CHECK(strcmp(hrp, "npub") == 0 && memcmp(dec, pk, 32) == 0, "decode npub exact");

    must_hex("67dea2ed018072d675f5415ecfaed7d2597555e202d85b3d65ea4e58d2d92ffa", sk, 32);
    const char *exp_nsec = "nsec1vl029mgpspedva04g90vltkh6fvh240zqtv9k0t9af8935ke9laqsnlfe5";
    CHECK(hornet_bech32_encode32("nsec", sk, out, sizeof(out)) == 0, "encode nsec");
    CHECK(strcmp(out, exp_nsec) == 0, "nip19 official nsec vector");
    CHECK(hornet_bech32_decode32(exp_nsec, hrp, sizeof(hrp), dec) == 0, "decode nsec");
    CHECK(strcmp(hrp, "nsec") == 0 && memcmp(dec, sk, 32) == 0, "decode nsec exact");

    /* Uppercase decode valid per BIP-173 */
    const char *upper_npub = "NPUB180CVV07TJDRRGPA0J7J7TMNYL2YR6YR7L8J4S3EVF6U64TH6GKWSYJH6W6";
    CHECK(hornet_bech32_decode32(upper_npub, hrp, sizeof(hrp), dec) == 0, "decode uppercase npub");
    CHECK(strcmp(hrp, "npub") == 0 && memcmp(dec, pk, 32) == 0, "uppercase npub exact");

    /* Mixed case rejected */
    const char *mixed_npub = "Npub180cvv07tjdrrgpa0j7j7tmnyl2yr6yr7l8j4s3evf6u64th6gkwsyjh6w6";
    CHECK(hornet_bech32_decode32(mixed_npub, hrp, sizeof(hrp), dec) != 0, "reject mixed case");

    /* Corrupted checksum rejected */
    char bad[128];
    strcpy(bad, exp_npub);
    bad[strlen(bad) - 1] = 'q';
    CHECK(hornet_bech32_decode32(bad, hrp, sizeof(hrp), dec) != 0, "reject bad checksum");

    /* Invalid character ('b', 'i', 'o' not in bech32 charset) */
    strcpy(bad, exp_npub);
    bad[10] = 'b';
    CHECK(hornet_bech32_decode32(bad, hrp, sizeof(hrp), dec) != 0, "reject invalid char");

    /* Too-small output buffer rejected */
    CHECK(hornet_bech32_encode32("npub", pk, out, 63) != 0, "reject too small out_cap");
    CHECK(hornet_bech32_encode32("npub", pk, out, 64) == 0, "exact out_cap works");
    CHECK(hornet_bech32_decode32(exp_npub, hrp, 4, dec) != 0, "reject too small hrp_cap");
    CHECK(hornet_bech32_decode32(exp_npub, hrp, 5, dec) == 0, "exact hrp_cap works");
}

int main(void) {
    test_sha256_hmac_hkdf();
    test_helpers();
    test_bip340_vectors();
    test_nip44_v2();
    test_bech32();

    if (g_failures > 0) {
        fprintf(stderr, "FAILED: %d check(s) failed\n", g_failures);
        return 1;
    }
    printf("ALL CRYPTO TESTS PASSED\n");
    return 0;
}
