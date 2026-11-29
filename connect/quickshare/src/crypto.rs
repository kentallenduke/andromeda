// SPDX-License-Identifier: GPL-3.0-only

use crate::{
    decode,
    proto::{securegcm as g, securemessage as s},
    Error, Result,
};
use aes::cipher::{block_padding::Pkcs7, BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use prost::Message;
use ring::{agreement, digest, hkdf, hmac, rand::SystemRandom};

const PROTOCOL: &str = "AES_256_CBC-HMAC_SHA256";
const D2D_SALT: [u8; 32] = [
    0x82, 0xaa, 0x55, 0xa0, 0xd3, 0x97, 0xf8, 0x83, 0x46, 0xca, 0x1c, 0xee, 0x8d, 0x39, 0x09, 0xb9,
    0x5f, 0x13, 0xfa, 0x7d, 0xeb, 0x1d, 0x4a, 0xb3, 0x83, 0x76, 0xb8, 0x25, 0x6d, 0xa8, 0x55, 0x10,
];
const KEY_SALT: [u8; 32] = [
    0xbf, 0x9d, 0x2a, 0x53, 0xc6, 0x36, 0x16, 0xd7, 0x5d, 0xb0, 0xa7, 0x16, 0x5b, 0x91, 0xc1, 0xef,
    0x73, 0xe5, 0x37, 0xf2, 0x42, 0x74, 0x05, 0xfa, 0x23, 0x61, 0x0a, 0x4b, 0xe6, 0x57, 0x64, 0x2e,
];

fn expand(salt: &[u8], input: &[u8], info: &[u8]) -> Result<[u8; 32]> {
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, salt).extract(input);
    let info = [info];
    let okm = prk
        .expand(&info, hkdf::HKDF_SHA256)
        .map_err(|_| Error("key derivation failed"))?;
    let mut output = [0; 32];
    okm.fill(&mut output)
        .map_err(|_| Error("key derivation failed"))?;
    Ok(output)
}
pub fn pin(auth: &[u8]) -> String {
    let mut hash = 0i32;
    let mut multiplier = 1i32;
    for byte in auth {
        let signed = i32::from(*byte as i8);
        // Bounds: |hash| < 9973, multiplier < 9973, |signed| <= 128.
        hash = hash.wrapping_add(signed.wrapping_mul(multiplier)) % 9973;
        multiplier = multiplier.wrapping_mul(31) % 9973;
    }
    format!("{:04}", hash.unsigned_abs())
}
fn coordinate(bytes: &[u8]) -> Result<[u8; 32]> {
    if bytes.is_empty() {
        return Err(Error("invalid public key"));
    }
    let significant = bytes
        .iter()
        .position(|b| *b != 0)
        .map_or(&[][..], |i| bytes.get(i..).unwrap_or(&[]));
    if significant.len() > 32 {
        return Err(Error("invalid public key"));
    }
    let mut result = [0; 32];
    result
        .get_mut(32usize.saturating_sub(significant.len())..)
        .ok_or(Error("invalid public key"))?
        .copy_from_slice(significant);
    Ok(result)
}
fn encode_coordinate(bytes: &[u8]) -> Vec<u8> {
    // Keep the 32-byte width for peers which cannot pad short coordinates.
    // The optional sign byte still makes a high-bit coordinate positive.
    let mut result = Vec::new();
    if bytes.first().is_some_and(|b| b & 0x80 != 0) {
        result.push(0);
    }
    result.extend_from_slice(bytes);
    result
}
fn public_key(private: &agreement::EphemeralPrivateKey) -> Result<Vec<u8>> {
    let point = private
        .compute_public_key()
        .map_err(|_| Error("key generation failed"))?;
    let point = point.as_ref();
    Ok(s::GenericPublicKey {
        r#type: s::PublicKeyType::EcP256.into(),
        ec_p256_public_key: Some(s::EcP256PublicKey {
            x: encode_coordinate(point.get(1..33).ok_or(Error("invalid public key"))?),
            y: encode_coordinate(point.get(33..65).ok_or(Error("invalid public key"))?),
        }),
        ..Default::default()
    }
    .encode_to_vec())
}
fn derive(
    private: agreement::EphemeralPrivateKey,
    peer: &[u8],
    client_init: &[u8],
    server_init: &[u8],
) -> Result<Keys> {
    let peer: s::GenericPublicKey = decode(peer)?;
    if peer.r#type != s::PublicKeyType::EcP256 as i32
        || peer.rsa2048_public_key.is_some()
        || peer.dh2048_public_key.is_some()
    {
        return Err(Error("invalid public key"));
    }
    let peer = peer.ec_p256_public_key.ok_or(Error("invalid public key"))?;
    let mut point = vec![4];
    point.extend_from_slice(&coordinate(&peer.x)?);
    point.extend_from_slice(&coordinate(&peer.y)?);
    let peer = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, point);
    let secret = agreement::agree_ephemeral(private, &peer, |secret| {
        digest::digest(&digest::SHA256, secret)
    })
    .map_err(|_| Error("invalid public key"))?;
    derive_secret(secret.as_ref(), client_init, server_init)
}
fn derive_secret(secret: &[u8], client_init: &[u8], server_init: &[u8]) -> Result<Keys> {
    let mut info = client_init.to_vec();
    info.extend_from_slice(server_init);
    let auth = expand(b"UKEY2 v1 auth", secret, &info)?;
    let next = expand(b"UKEY2 v1 next", secret, &info)?;
    let client = expand(&D2D_SALT, &next, b"client")?;
    let server = expand(&D2D_SALT, &next, b"server")?;
    Ok(Keys {
        pin: pin(&auth),
        client_enc: expand(&KEY_SALT, &client, b"ENC:2")?,
        client_sig: expand(&KEY_SALT, &client, b"SIG:1")?,
        server_enc: expand(&KEY_SALT, &server, b"ENC:2")?,
        server_sig: expand(&KEY_SALT, &server, b"SIG:1")?,
    })
}
fn message(kind: g::ukey2_message::Type, data: Vec<u8>) -> Vec<u8> {
    g::Ukey2Message {
        message_type: Some(kind.into()),
        message_data: Some(data),
    }
    .encode_to_vec()
}
fn parse<T: Message + Default>(bytes: &[u8], kind: g::ukey2_message::Type) -> Result<T> {
    if bytes.len() > crate::framing::MAX_CLEARTEXT_FRAME {
        return Err(Error("frame too large"));
    }
    let msg: g::Ukey2Message = decode(bytes)?;
    if msg.message_type != Some(kind as i32) {
        return Err(Error("unexpected handshake message"));
    }
    decode(
        msg.message_data
            .as_deref()
            .ok_or(Error("missing handshake data"))?,
    )
}
fn private_key() -> Result<agreement::EphemeralPrivateKey> {
    agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &SystemRandom::new())
        .map_err(|_| Error("key generation failed"))
}

// Ownership makes replaying a finished state impossible, even for local callers.
pub struct ServerHandshake {
    private: agreement::EphemeralPrivateKey,
    client_init: Vec<u8>,
    server_init: Vec<u8>,
    commitment: Vec<u8>,
}
impl ServerHandshake {
    pub fn start(bytes: &[u8]) -> Result<(Self, Vec<u8>)> {
        crate::preflight::check(bytes, &[(&[2, 3], 16)])?;
        let init: g::Ukey2ClientInit = parse(bytes, g::ukey2_message::Type::ClientInit)?;
        if init.version != Some(1)
            || init.random().len() != 32
            || init.next_protocol() != PROTOCOL
            || init.cipher_commitments.len() > 16
        {
            return Err(Error("invalid client init"));
        }
        let commitment = init
            .cipher_commitments
            .iter()
            .find(|c| c.handshake_cipher == Some(g::Ukey2HandshakeCipher::P256Sha512 as i32))
            .ok_or(Error("unsupported cipher"))?
            .commitment()
            .to_vec();
        if commitment.len() != 64 {
            return Err(Error("invalid commitment"));
        }
        let private = private_key()?;
        let reply = message(
            g::ukey2_message::Type::ServerInit,
            g::Ukey2ServerInit {
                version: Some(1),
                random: Some(crate::random::<32>()?.to_vec()),
                handshake_cipher: Some(g::Ukey2HandshakeCipher::P256Sha512.into()),
                public_key: Some(public_key(&private)?),
            }
            .encode_to_vec(),
        );
        Ok((
            Self {
                private,
                commitment,
                client_init: bytes.to_vec(),
                server_init: reply.clone(),
            },
            reply,
        ))
    }
    pub fn finish(self, bytes: &[u8]) -> Result<Keys> {
        if digest::digest(&digest::SHA512, bytes).as_ref() != self.commitment {
            return Err(Error("commitment mismatch"));
        }
        let finish: g::Ukey2ClientFinished = parse(bytes, g::ukey2_message::Type::ClientFinish)?;
        derive(
            self.private,
            finish
                .public_key
                .as_deref()
                .ok_or(Error("missing public key"))?,
            &self.client_init,
            &self.server_init,
        )
    }
}
pub struct ClientHandshake {
    private: agreement::EphemeralPrivateKey,
    init: Vec<u8>,
    finish: Vec<u8>,
}
impl ClientHandshake {
    pub fn start() -> Result<(Self, Vec<u8>)> {
        let private = private_key()?;
        let finish = message(
            g::ukey2_message::Type::ClientFinish,
            g::Ukey2ClientFinished {
                public_key: Some(public_key(&private)?),
            }
            .encode_to_vec(),
        );
        let init = message(
            g::ukey2_message::Type::ClientInit,
            g::Ukey2ClientInit {
                version: Some(1),
                random: Some(crate::random::<32>()?.to_vec()),
                next_protocol: Some(PROTOCOL.into()),
                cipher_commitments: vec![g::ukey2_client_init::CipherCommitment {
                    handshake_cipher: Some(g::Ukey2HandshakeCipher::P256Sha512.into()),
                    commitment: Some(digest::digest(&digest::SHA512, &finish).as_ref().to_vec()),
                }],
            }
            .encode_to_vec(),
        );
        Ok((
            Self {
                private,
                init: init.clone(),
                finish,
            },
            init,
        ))
    }
    pub fn finish(self, bytes: &[u8]) -> Result<(Keys, Vec<u8>)> {
        let init: g::Ukey2ServerInit = parse(bytes, g::ukey2_message::Type::ServerInit)?;
        if init.version != Some(1)
            || init.random().len() != 32
            || init.handshake_cipher != Some(g::Ukey2HandshakeCipher::P256Sha512 as i32)
        {
            return Err(Error("invalid server init"));
        }
        let keys = derive(
            self.private,
            init.public_key
                .as_deref()
                .ok_or(Error("missing public key"))?,
            &self.init,
            bytes,
        )?;
        Ok((keys, self.finish))
    }
}
pub struct Keys {
    pub pin: String,
    client_enc: [u8; 32],
    client_sig: [u8; 32],
    server_enc: [u8; 32],
    server_sig: [u8; 32],
}
impl Keys {
    pub fn channel(self, server: bool) -> Channel {
        let (send_enc, send_sig, recv_enc, recv_sig) = if server {
            (
                self.server_enc,
                self.server_sig,
                self.client_enc,
                self.client_sig,
            )
        } else {
            (
                self.client_enc,
                self.client_sig,
                self.server_enc,
                self.server_sig,
            )
        };
        Channel {
            send_enc,
            send_sig,
            recv_enc,
            recv_sig,
            sent: 0,
            received: 0,
        }
    }
}
pub struct Channel {
    send_enc: [u8; 32],
    send_sig: [u8; 32],
    recv_enc: [u8; 32],
    recv_sig: [u8; 32],
    sent: i32,
    received: i32,
}
impl Channel {
    pub fn encrypt(&mut self, plaintext: &[u8]) -> Result<Vec<u8>> {
        if plaintext.len() > crate::framing::MAX_FRAME.saturating_sub(1024) {
            return Err(Error("frame too large"));
        }
        let seq = self
            .sent
            .checked_add(1)
            .ok_or(Error("sequence exhausted"))?;
        let data = g::DeviceToDeviceMessage {
            sequence_number: Some(seq),
            message: Some(plaintext.to_vec()),
        }
        .encode_to_vec();
        let iv = crate::random::<16>()?;
        let body = cbc::Encryptor::<aes::Aes256>::new((&self.send_enc).into(), (&iv).into())
            .encrypt_padded_vec_mut::<Pkcs7>(&data);
        let hb = s::HeaderAndBody {
            header: s::Header {
                signature_scheme: s::SigScheme::HmacSha256.into(),
                encryption_scheme: s::EncScheme::Aes256Cbc.into(),
                iv: Some(iv.to_vec()),
                public_metadata: Some(
                    g::GcmMetadata {
                        r#type: g::Type::DeviceToDeviceMessage.into(),
                        version: Some(1),
                    }
                    .encode_to_vec(),
                ),
                ..Default::default()
            },
            body,
        }
        .encode_to_vec();
        let signature = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, &self.send_sig), &hb)
            .as_ref()
            .to_vec();
        self.sent = seq;
        Ok(s::SecureMessage {
            header_and_body: hb,
            signature,
        }
        .encode_to_vec())
    }
    pub fn decrypt(&mut self, bytes: &[u8]) -> Result<Vec<u8>> {
        let secure: s::SecureMessage = decode(bytes)?;
        hmac::verify(
            &hmac::Key::new(hmac::HMAC_SHA256, &self.recv_sig),
            &secure.header_and_body,
            &secure.signature,
        )
        .map_err(|_| Error("authentication failed"))?;
        let hb: s::HeaderAndBody = decode(&secure.header_and_body)?;
        if hb.header.signature_scheme != s::SigScheme::HmacSha256 as i32
            || hb.header.encryption_scheme != s::EncScheme::Aes256Cbc as i32
            || hb.header.associated_data_length() != 0
            || hb.header.verification_key_id.is_some()
            || hb.header.decryption_key_id.is_some()
        {
            return Err(Error("invalid secure header"));
        }
        let metadata: g::GcmMetadata = decode(
            hb.header
                .public_metadata
                .as_deref()
                .ok_or(Error("missing metadata"))?,
        )?;
        if metadata.r#type != g::Type::DeviceToDeviceMessage as i32 || metadata.version != Some(1) {
            return Err(Error("invalid secure metadata"));
        }
        let iv: [u8; 16] = hb.header.iv().try_into().map_err(|_| Error("invalid iv"))?;
        let data = cbc::Decryptor::<aes::Aes256>::new((&self.recv_enc).into(), (&iv).into())
            .decrypt_padded_vec_mut::<Pkcs7>(&hb.body)
            .map_err(|_| Error("invalid ciphertext"))?;
        let data: g::DeviceToDeviceMessage = decode(&data)?;
        let seq = self
            .received
            .checked_add(1)
            .ok_or(Error("sequence exhausted"))?;
        if data.sequence_number != Some(seq) {
            return Err(Error("invalid sequence"));
        }
        let plaintext = data.message.ok_or(Error("missing secure body"))?;
        self.received = seq;
        Ok(plaintext)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transport_replacement_keeps_both_sequence_counters() {
        let (client, init) = ClientHandshake::start().unwrap();
        let (server, reply) = ServerHandshake::start(&init).unwrap();
        let (keys, finish) = client.finish(&reply).unwrap();
        let mut a = keys.channel(false);
        let mut b = server.finish(&finish).unwrap().channel(true);
        let old_transport = a.encrypt(b"old payload").unwrap();
        assert_eq!(b.decrypt(&old_transport).unwrap(), b"old payload");
        assert_eq!(
            a.decrypt(&b.encrypt(b"old control").unwrap()).unwrap(),
            b"old control"
        );
        // The endpoint owns the context; neither plaintext introductions nor
        // teardown change it when the transport changes.
        let mut replacement_a = a;
        let mut replacement_b = b;
        let new_transport = replacement_a.encrypt(b"next payload").unwrap();
        assert_eq!(
            replacement_b.decrypt(&new_transport).unwrap(),
            b"next payload"
        );
        assert_eq!(
            replacement_a
                .decrypt(&replacement_b.encrypt(b"new control").unwrap())
                .unwrap(),
            b"new control"
        );
        assert_eq!((replacement_a.sent, replacement_a.received), (2, 2));
        assert_eq!((replacement_b.sent, replacement_b.received), (2, 2));
        assert!(replacement_b.decrypt(&old_transport).is_err());
    }
    #[test]
    fn client_commitments_preflight_before_prost() {
        // Tiny crafted encoding suffices: the 17th empty commitment trips the counter.
        // Each entry is deliberately followed by invalid data so a prost-first decode differs.
        let mut commitments = [0x1a, 0].repeat(17);
        commitments.push(0xff);
        let init = message(g::ukey2_message::Type::ClientInit, commitments);
        assert_eq!(
            ServerHandshake::start(&init).err(),
            Some(Error("too many protobuf entries"))
        );
        let mut split = message(g::ukey2_message::Type::ClientInit, [0x1a, 0].repeat(16));
        split.extend(message(g::ukey2_message::Type::ClientInit, vec![0x1a, 0]));
        assert_eq!(
            ServerHandshake::start(&split).err(),
            Some(Error("too many protobuf entries"))
        );
    }
    #[test]
    fn ukey2_and_d2d_both_directions() {
        for _ in 0..16 {
            let (client, init) = ClientHandshake::start().unwrap();
            let (server, reply) = ServerHandshake::start(&init).unwrap();
            let (client, finish) = client.finish(&reply).unwrap();
            let server = server.finish(&finish).unwrap();
            assert_eq!(client.pin, server.pin);
            assert_eq!(client.client_enc, server.client_enc);
            assert_eq!(client.server_sig, server.server_sig);
            let (mut client, mut server) = (client.channel(false), server.channel(true));
            let bytes = client.encrypt(b"hello").unwrap();
            assert_eq!(server.decrypt(&bytes).unwrap(), b"hello");
            assert!(server.decrypt(&bytes).is_err());
            let reply = server.encrypt(b"world").unwrap();
            let mut bad = reply.clone();
            *bad.last_mut().unwrap() ^= 1;
            assert!(client.decrypt(&bad).is_err());
            assert_eq!(client.decrypt(&reply).unwrap(), b"world");
            let _skipped = server.encrypt(b"skip").unwrap();
            assert!(client.decrypt(&server.encrypt(b"gap").unwrap()).is_err());
        }
    }
    #[test]
    fn committed_invalid_curve_point_is_rejected() {
        let finish = message(
            g::ukey2_message::Type::ClientFinish,
            g::Ukey2ClientFinished {
                public_key: Some(
                    s::GenericPublicKey {
                        r#type: s::PublicKeyType::EcP256.into(),
                        ec_p256_public_key: Some(s::EcP256PublicKey {
                            x: vec![0; 32],
                            y: vec![0; 32],
                        }),
                        ..Default::default()
                    }
                    .encode_to_vec(),
                ),
            }
            .encode_to_vec(),
        );
        let init = message(
            g::ukey2_message::Type::ClientInit,
            g::Ukey2ClientInit {
                version: Some(1),
                random: Some(vec![1; 32]),
                next_protocol: Some(PROTOCOL.into()),
                cipher_commitments: vec![g::ukey2_client_init::CipherCommitment {
                    handshake_cipher: Some(g::Ukey2HandshakeCipher::P256Sha512.into()),
                    commitment: Some(digest::digest(&digest::SHA512, &finish).as_ref().to_vec()),
                }],
            }
            .encode_to_vec(),
        );
        let (server, _) = ServerHandshake::start(&init).unwrap();
        assert!(server.finish(&finish).is_err());
    }
    #[test]
    fn independent_hkdf_pin_vector() {
        // Python stdlib hmac/hashlib, independent of ring and these state machines.
        let keys = derive_secret(&[0; 32], b"client-init", b"server-init").unwrap();
        assert_eq!(keys.pin, "4540");
        let hex = |bytes: [u8; 32]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(
            hex(keys.client_enc),
            "a1ebe5f17e7b3172259a67970e4c321a96c76c6fe620379f7c60b659a062be75"
        );
        assert_eq!(
            hex(keys.client_sig),
            "28652780187b2eb2abdacea9a84b2d5cf25e48db122f5376b85070ade4dc7b03"
        );
        assert_eq!(
            hex(keys.server_enc),
            "fbab74362c433a0b81d92c0235d5a2e90e00fd27b4f31d1c153fa6b6177e063a"
        );
        assert_eq!(
            hex(keys.server_sig),
            "df4a003200bf8ef8d715dcb487afbb822cde63e6473b20b0f273a9d6bf2036ac"
        );
    }
    #[test]
    fn malformed_handshakes_and_coordinates() {
        assert!(ServerHandshake::start(&[]).is_err());
        let (client, init) = ClientHandshake::start().unwrap();
        assert!(client.finish(&init).is_err());
        let (_, init) = ClientHandshake::start().unwrap();
        let (server, _) = ServerHandshake::start(&init).unwrap();
        assert!(server.finish(b"wrong commitment").is_err());
        assert_eq!(coordinate(&[1]).unwrap()[31], 1);
        assert_eq!(coordinate(&[0; 33]).unwrap(), [0; 32]);
        assert!(coordinate(&[1; 33]).is_err());
        assert_eq!(coordinate(&[0; 34]).unwrap(), [0; 32]);
        assert!(coordinate(&[1; 34]).is_err());
        assert_eq!(pin(&[255]), "0001");
        assert_eq!(encode_coordinate(&[0; 32]).len(), 32);
        assert_eq!(encode_coordinate(&[0x80; 32]).len(), 33);
    }
}
