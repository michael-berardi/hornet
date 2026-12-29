/* SPDX-License-Identifier: Apache-2.0 */
#ifndef HORNET_CRYPTO_H
#define HORNET_CRYPTO_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* SHA-256 (CommonCrypto on macOS, portable fallback elsewhere). */
void hornet_sha256(const uint8_t *data, size_t len, uint8_t out[32]);

/* HMAC-SHA256 */
void hornet_hmac_sha256(const uint8_t *key, size_t key_len,
                        const uint8_t *msg, size_t msg_len,
                        uint8_t out[32]);

/* HKDF-SHA256 Extract & Expand (RFC 5869) */
void hornet_hkdf_extract(const uint8_t *salt, size_t salt_len,
                         const uint8_t *ikm, size_t ikm_len,
                         uint8_t prk[32]);
int hornet_hkdf_expand(const uint8_t prk[32],
                       const uint8_t *info, size_t info_len,
                       uint8_t *okm, size_t okm_len);

/* Constant-time byte comparison: returns 1 if equal, 0 otherwise. */
int hornet_ct_equal(const uint8_t *a, const uint8_t *b, size_t len);

/* Secure memory wipe. */
void hornet_wipe(void *ptr, size_t len);

/* Cryptographically secure random bytes (getentropy / arc4random_buf). Returns 0 on ok. */
int hornet_random_bytes(uint8_t *out, size_t len);

/* Hex encoding/decoding helpers. */
void hornet_hex_encode(const uint8_t *in, size_t len, char *out_hex);
int hornet_hex_decode(const char *hex, uint8_t *out, size_t out_len);

/* secp256k1 keypair & BIP-340 Schnorr (all return 0 on success, non-zero on error). */
int hornet_secp256k1_pubkey(const uint8_t sk[32], uint8_t xonly_pk[32]);
int hornet_bip340_sign(const uint8_t sk[32], const uint8_t msg32[32],
                       const uint8_t aux_rand32[32], uint8_t sig64[64]);
int hornet_bip340_verify(const uint8_t xonly_pk[32], const uint8_t msg32[32],
                         const uint8_t sig64[64]);

/* secp256k1 ECDH x-coordinate for NIP-44 (returns 32-byte shared X). */
int hornet_secp256k1_ecdh_x(const uint8_t sk[32], const uint8_t xonly_pk[32],
                            uint8_t shared_x[32]);

/* NIP-44 v2 conversation key + encrypt/decrypt (malloc'd strings; caller frees). */
int hornet_nip44_conversation_key(const uint8_t sk[32], const uint8_t xonly_pk[32],
                                  uint8_t conv_key[32]);
char *hornet_nip44_encrypt_with_nonce(const uint8_t conv_key[32],
                                      const uint8_t *plaintext, size_t plaintext_len,
                                      const uint8_t nonce[32]);
char *hornet_nip44_encrypt(const uint8_t conv_key[32],
                           const uint8_t *plaintext, size_t plaintext_len);
char *hornet_nip44_decrypt(const uint8_t conv_key[32],
                           const char *payload_b64,
                           size_t *out_len);

/* Bech32 encoding/decoding for Nostr nsec1 / npub1 (32-byte payload). */
int hornet_bech32_encode32(const char *hrp, const uint8_t data[32],
                           char *out, size_t out_cap);
int hornet_bech32_decode32(const char *str, char *hrp_out, size_t hrp_cap,
                           uint8_t data_out[32]);

#ifdef __cplusplus
}
#endif

#endif /* HORNET_CRYPTO_H */
