use crate::Result;
use andromeda_connect_proto::{
    der::certificate_fields, encode_packet, identity_packet, parse_identity, parse_packet,
    validate_device_id, IdentityBody, Packet, MAX_LINE_BYTES,
};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{
        ring::default_provider, verify_tls12_signature, verify_tls13_signature, CryptoProvider,
    },
    server::danger::{ClientCertVerified, ClientCertVerifier},
    sign::CertifiedKey,
    ClientConfig, CommonState, DigitallySignedStruct, DistinguishedName, ServerConfig,
    SignatureScheme,
};
use rustls_pki_types::{
    pem::{PemObject, SectionKind},
    CertificateDer, PrivateKeyDer, ServerName, UnixTime,
};
use std::{sync::Arc, time::Duration};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio_rustls::{TlsAcceptor, TlsConnector, TlsStream};

pub const MAX_PEM_BYTES: usize = 16 * 1024;

pub fn certificate(pem: &str) -> Result<CertificateDer<'static>> {
    if pem.len() > MAX_PEM_BYTES {
        return Err("certificate too large".into());
    }
    let text = pem.trim();
    if !text.starts_with("-----BEGIN CERTIFICATE-----")
        || !text.ends_with("-----END CERTIFICATE-----")
        || text.matches("-----BEGIN ").count() != 1
        || text.matches("-----END ").count() != 1
    {
        return Err("expected single certificate".into());
    }
    let mut sections = <(SectionKind, Vec<u8>)>::pem_slice_iter(text.as_bytes());
    let (kind, der) = sections.next().ok_or("missing certificate")??;
    if kind != SectionKind::Certificate || sections.next().is_some() {
        return Err("expected single certificate".into());
    }
    let fields = certificate_fields(&der)?;
    validate_device_id(fields.common_name)?;
    // Also validate the complete X.509 encoding with rustls's own parser.
    rustls::server::ParsedCertificate::try_from(&CertificateDer::from(der.clone()))?;
    Ok(CertificateDer::from(der))
}

#[derive(Clone)]
pub struct Credentials {
    pub cert: CertificateDer<'static>,
    key: Arc<CertifiedKey>,
}
impl Credentials {
    pub fn from_pem(cert: &str, key: &[u8]) -> Result<Self> {
        if key.len() > MAX_PEM_BYTES {
            return Err("key too large".into());
        }
        let cert = certificate(cert)?;
        let key = PrivateKeyDer::from_pem_slice(key)?;
        let key = CertifiedKey::from_der(vec![cert.clone()], key, &default_provider())?;
        key.keys_match()?;
        Ok(Self {
            cert,
            key: Arc::new(key),
        })
    }
    pub(crate) fn configs(&self) -> Result<(Arc<ClientConfig>, Arc<ServerConfig>)> {
        let provider = Arc::new(default_provider());
        let verifier = Arc::new(Signatures(provider.clone()));
        let client = ClientConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(verifier.clone())
            .with_client_cert_resolver(Arc::new(rustls::sign::SingleCertAndKey::from(
                self.key.clone(),
            )));
        let server = ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_client_cert_verifier(verifier)
            .with_cert_resolver(Arc::new(rustls::sign::SingleCertAndKey::from(
                self.key.clone(),
            )));
        Ok((Arc::new(client), Arc::new(server)))
    }
}

// Self-signed KDE Connect certificates are authenticated after the handshake.
// Accepting a certificate here must still require proof of its private key.
#[derive(Debug)]
struct Signatures(Arc<CryptoProvider>);
impl ServerCertVerifier for Signatures {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}
impl ClientCertVerifier for Signatures {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> std::result::Result<ClientCertVerified, rustls::Error> {
        Ok(ClientCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> std::result::Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(
            message,
            cert,
            dss,
            &self.0.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

// fill_buf never consumes the next line; the cap is checked before extending.
// Keep this future alive across select! calls (it owns the partial line).
pub async fn read_packet<R: AsyncBufRead + Unpin>(reader: &mut R) -> Result<Packet> {
    let mut line = Vec::new();
    loop {
        let bytes = reader.fill_buf().await?;
        if bytes.is_empty() {
            return Err("link closed".into());
        }
        let end = bytes.iter().position(|b| *b == b'\n').map(|n| n + 1);
        let count = end.unwrap_or(bytes.len());
        if line.len() + count > MAX_LINE_BYTES {
            return Err("line cap exceeded".into());
        }
        line.extend_from_slice(&bytes[..count]);
        reader.consume(count);
        if end.is_some() {
            return Ok(parse_packet(&line)?);
        }
        if line.len() == MAX_LINE_BYTES {
            return Err("line cap exceeded".into());
        }
    }
}
pub async fn send_packet<W: AsyncWrite + Unpin>(writer: &mut W, packet: &Packet) -> Result<()> {
    writer.write_all(&encode_packet(packet)?).await?;
    writer.flush().await?;
    Ok(())
}

pub trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
pub type BoxIo = Box<dyn Io>;
pub struct Link {
    pub stream: BufReader<BoxIo>,
    pub identity: IdentityBody,
    pub certificate: CertificateDer<'static>,
    pub address: Option<std::net::SocketAddr>,
    pub local_address: Option<std::net::SocketAddr>,
}

pub fn check_peer(
    identity: &IdentityBody,
    cert: &CertificateDer<'_>,
    pin: Option<&[u8]>,
) -> Result<()> {
    if certificate_fields(cert.as_ref())?.common_name != identity.device_id {
        return Err("certificate identity mismatch".into());
    }
    if pin.is_some_and(|pin| pin != cert.as_ref()) {
        tracing::warn!("peer certificate does not match stored trust");
        return Err("certificate pin mismatch".into());
    }
    Ok(())
}

// `outer` is the UDP identity on outgoing TCP, None on incoming TCP. Preserve
// plaintext read-ahead inside BufReader when handing the transport to rustls.
pub async fn handshake<S: Io + 'static>(
    stream: S,
    outer: Option<IdentityBody>,
    ours: &IdentityBody,
    credentials: &Credentials,
) -> Result<Link> {
    tokio::time::timeout(Duration::from_secs(10), async {
        let mut stream = BufReader::new(stream);
        let (client, server) = credentials.configs()?;
        let (outer, tls) = if let Some(outer) = outer {
            send_packet(&mut stream, &identity_packet(ours)?).await?;
            let tls = TlsAcceptor::from(server).accept(stream).await?;
            (outer, TlsStream::Server(tls))
        } else {
            let outer = parse_identity(read_packet(&mut stream).await?)?;
            let name = ServerName::try_from(outer.device_id.clone())
                .unwrap_or_else(|_| ServerName::try_from("kdeconnect.local").unwrap());
            let tls = TlsConnector::from(client).connect(name, stream).await?;
            (outer, TlsStream::Client(tls))
        };
        let certificate = tls
            .get_ref()
            .1
            .peer_certificates()
            .and_then(|certs| certs.first())
            .ok_or("missing peer certificate")?
            .clone()
            .into_owned();
        let mut stream = BufReader::new(Box::new(tls) as BoxIo);
        send_packet(&mut stream, &identity_packet(ours)?).await?;
        let identity = parse_identity(read_packet(&mut stream).await?)?;
        if identity.device_id != outer.device_id
            || identity.protocol_version != outer.protocol_version
            || identity.device_id == ours.device_id
        {
            return Err("inner identity mismatch".into());
        }
        check_peer(&identity, &certificate, None)?;
        Ok(Link {
            stream,
            identity,
            certificate,
            address: None,
            local_address: None,
        })
    })
    .await?
}

pub fn payload_acceptor(credentials: &Credentials) -> Result<TlsAcceptor> {
    let (_, server) = credentials.configs()?;
    Ok(TlsAcceptor::from(server))
}

pub fn payload_peer_matches(tls: &CommonState, pin: &[u8]) -> bool {
    tls.peer_certificates()
        .and_then(|certs| certs.first())
        .is_some_and(|cert| cert.as_ref() == pin)
}

pub async fn payload_reader<S: Io + 'static>(
    stream: S,
    credentials: &Credentials,
    pin: &[u8],
    size: usize,
) -> Result<Vec<u8>> {
    use tokio::io::AsyncReadExt;
    if size == 0 || size > crate::features::notifications::MAX_ICON as usize {
        return Err("payload size rejected".into());
    }
    let (client, _) = credentials.configs()?;
    let mut tls = TlsConnector::from(client)
        .connect(ServerName::try_from("kdeconnect.local")?, stream)
        .await?;
    if !payload_peer_matches(tls.get_ref().1, pin) {
        return Err("payload certificate pin mismatch".into());
    }
    let mut bytes = vec![0; size];
    tls.read_exact(&mut bytes).await?;
    if !crate::features::notifications::image(&bytes) {
        return Err("payload is not an image".into());
    }
    Ok(bytes)
}
pub async fn download(
    address: std::net::SocketAddr,
    credentials: &Credentials,
    pin: &[u8],
    size: usize,
) -> Result<Vec<u8>> {
    tokio::time::timeout(Duration::from_secs(10), async {
        let stream = tokio::net::TcpStream::connect(address).await?;
        payload_reader(stream, credentials, pin, size).await
    })
    .await?
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair};
    pub fn credentials(id: &str) -> Credentials {
        let (cert, key) = pem_identity(id);
        Credentials::from_pem(&cert, key.as_bytes()).unwrap()
    }
    pub fn pem_identity(id: &str) -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::default();
        params.distinguished_name = DistinguishedName::new();
        params.distinguished_name.push(DnType::CommonName, id);
        (params.self_signed(&key).unwrap().pem(), key.serialize_pem())
    }
    fn identity(byte: char) -> IdentityBody {
        crate::lan::our_identity(byte.to_string().repeat(32), "Test".into(), "laptop".into())
    }
    pub async fn duplex_links() -> (Link, Link) {
        let a = identity('a');
        let b = identity('b');
        let ca = credentials(&a.device_id);
        let cb = credentials(&b.device_id);
        let (left, right) = tokio::io::duplex(4096);
        let (a, b) = tokio::join!(
            handshake(left, Some(b.clone()), &a, &ca),
            handshake(right, None, &b, &cb)
        );
        (a.unwrap(), b.unwrap())
    }
    #[tokio::test]
    async fn mutual_tls_both_roles_and_authoritative_inner_identity() {
        let a = identity('a');
        let b = identity('b');
        let ca = credentials(&a.device_id);
        let cb = credentials(&b.device_id);
        let mut stale_udp = b.clone();
        stale_udp.device_name = "Old".into();
        let (left, right) = tokio::io::duplex(1024);
        let (left, right) = tokio::join!(
            handshake(left, Some(stale_udp), &a, &ca),
            handshake(right, None, &b, &cb)
        );
        let mut left = left.unwrap();
        let mut right = right.unwrap();
        assert_eq!(left.identity, b);
        assert_eq!(right.identity, a);
        assert_eq!(left.certificate, cb.cert);
        assert_eq!(right.certificate, ca.cert);
        let packet = crate::pairing::pair_packet(true, 123);
        send_packet(&mut left.stream, &packet).await.unwrap();
        assert_eq!(read_packet(&mut right.stream).await.unwrap(), packet);
    }
    #[tokio::test]
    async fn identity_mismatch_and_pin_mismatch_drop() {
        let a = identity('a');
        let b = identity('b');
        let ca = credentials(&a.device_id);
        let cb = credentials(&b.device_id);
        let mut wrong = b.clone();
        wrong.device_id = "c".repeat(32);
        let (left, right) = tokio::io::duplex(4096);
        let (left, right) = tokio::join!(
            handshake(left, Some(wrong), &a, &ca),
            handshake(right, None, &b, &cb)
        );
        assert!(left.is_err());
        drop(right);
        let (left, mut right) = duplex_links().await;
        assert!(check_peer(
            &left.identity,
            &left.certificate,
            Some(left.certificate.as_ref())
        )
        .is_ok());
        assert!(check_peer(&left.identity, &left.certificate, Some(ca.cert.as_ref())).is_err());
        drop(left);
        assert!(read_packet(&mut right.stream).await.is_err());
        let bad_cn = credentials(&"d".repeat(32));
        let (left, right) = tokio::io::duplex(4096);
        let (left, right) = tokio::join!(
            handshake(left, Some(b.clone()), &a, &ca),
            handshake(right, None, &b, &bad_cn)
        );
        assert!(left.is_err());
        drop(right);
    }
    #[tokio::test]
    async fn client_certificate_is_mandatory() {
        let ours = credentials(&"a".repeat(32));
        let (_, server) = ours.configs().unwrap();
        let client = ClientConfig::builder_with_provider(Arc::new(default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Signatures(Arc::new(default_provider()))))
            .with_no_client_auth();
        let (left, right) = tokio::io::duplex(4096);
        let (server, client) = tokio::join!(
            TlsAcceptor::from(server).accept(left),
            TlsConnector::from(Arc::new(client))
                .connect(ServerName::try_from("test.local").unwrap(), right)
        );
        assert!(server.is_err());
        drop(client);
    }
    #[tokio::test]
    async fn rsa_legacy_key_and_both_tls_versions() {
        // Public test-only key; never used by a running service.
        let rsa = Credentials::from_pem(
            include_str!("../tests/fixtures/rsa-cert.pem"),
            include_bytes!("../tests/fixtures/rsa-key.pem"),
        )
        .unwrap();
        let ec = credentials(&"a".repeat(32));
        for version in [&rustls::version::TLS12, &rustls::version::TLS13] {
            let provider = Arc::new(default_provider());
            let verifier = Arc::new(Signatures(provider.clone()));
            for (client_key, server_key) in [(&rsa, &ec), (&ec, &rsa)] {
                let client = ClientConfig::builder_with_provider(provider.clone())
                    .with_protocol_versions(&[version])
                    .unwrap()
                    .dangerous()
                    .with_custom_certificate_verifier(verifier.clone())
                    .with_client_cert_resolver(Arc::new(rustls::sign::SingleCertAndKey::from(
                        client_key.key.clone(),
                    )));
                let server = ServerConfig::builder_with_provider(provider.clone())
                    .with_protocol_versions(&[version])
                    .unwrap()
                    .with_client_cert_verifier(verifier.clone())
                    .with_cert_resolver(Arc::new(rustls::sign::SingleCertAndKey::from(
                        server_key.key.clone(),
                    )));
                let (left, right) = tokio::io::duplex(4096);
                let (client, server) = tokio::join!(
                    TlsConnector::from(Arc::new(client))
                        .connect(ServerName::try_from("test.local").unwrap(), left),
                    TlsAcceptor::from(Arc::new(server)).accept(right)
                );
                let client = client.unwrap();
                let server = server.unwrap();
                assert_eq!(
                    client.get_ref().1.peer_certificates().unwrap()[0],
                    server_key.cert
                );
                assert_eq!(
                    server.get_ref().1.peer_certificates().unwrap()[0],
                    client_key.cert
                );
                assert_eq!(client.get_ref().1.protocol_version(), Some(version.version));
            }
        }
    }
    #[tokio::test]
    async fn handshake_signatures_are_checked_for_both_roles() {
        let a = identity('a');
        let b = identity('b');
        let ca = credentials(&a.device_id);
        let cb = credentials(&b.device_id);
        for bad_server in [true, false] {
            let bad = if bad_server { &ca } else { &cb };
            let wrong_key = if bad_server { &cb } else { &ca };
            let forged = Credentials {
                cert: bad.cert.clone(),
                key: Arc::new(CertifiedKey::new(
                    vec![bad.cert.clone()],
                    wrong_key.key.key.clone(),
                )),
            };
            let (left, right) = tokio::io::duplex(4096);
            let (server, client) = tokio::join!(
                handshake(
                    left,
                    Some(b.clone()),
                    &a,
                    if bad_server { &forged } else { &ca }
                ),
                handshake(right, None, &b, if bad_server { &cb } else { &forged })
            );
            assert!(server.is_err());
            assert!(client.is_err());
        }
    }
    #[tokio::test]
    async fn framing_is_bounded_before_newline_and_preserves_next_packet() {
        let (mut left, right) = tokio::io::duplex(1024);
        let writing = async {
            for _ in 0..MAX_LINE_BYTES / 1024 {
                left.write_all(&[b'x'; 1024]).await?;
            }
            // No LF and no EOF: the reader must reject at the cap itself.
            std::future::pending::<std::io::Result<()>>().await
        };
        let reading = async {
            let mut reader = BufReader::new(right);
            assert!(read_packet(&mut reader).await.is_err());
        };
        tokio::select! { _ = writing => panic!("writer unexpectedly finished"), _ = reading => {} }
        let packet = crate::pairing::pair_packet(false, 0);
        let line = encode_packet(&packet).unwrap();
        let bytes = [line.clone(), line].concat();
        let mut reader = BufReader::new(bytes.as_slice());
        assert_eq!(read_packet(&mut reader).await.unwrap(), packet);
        assert_eq!(read_packet(&mut reader).await.unwrap(), packet);
        assert!(read_packet(&mut reader).await.is_err());
    }
    #[tokio::test]
    async fn pinned_payload_client_checks_size_magic_pin_and_truncation() {
        let ours = credentials(&"a".repeat(32));
        let peer = credentials(&"b".repeat(32));
        let png: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x10\0\0\0\x10";
        let jpeg: &[u8] = b"\xff\xd8\xff\xe0\0\x04ab\xff\xc0\0\x11\x08\0\x10\0\x10extra";
        for (bytes, size, pin, ok) in [
            (png, 24, peer.cert.as_ref(), true),
            (jpeg, 19, peer.cert.as_ref(), true),
            (b"not image".as_slice(), 9, peer.cert.as_ref(), false),
            (b"\x89PNG".as_slice(), 8, peer.cert.as_ref(), false),
            (png, 24, ours.cert.as_ref(), false),
        ] {
            let (_, config) = peer.configs().unwrap();
            let (left, right) = tokio::io::duplex(4096);
            let server = async {
                if let Ok(mut tls) = TlsAcceptor::from(config).accept(right).await {
                    let _ = tls.write_all(bytes).await;
                    let _ = tls.shutdown().await;
                }
            };
            let (result, ()) = tokio::join!(payload_reader(left, &ours, pin, size), server);
            assert_eq!(result.is_ok(), ok);
        }
        let (left, _) = tokio::io::duplex(1);
        assert!(
            payload_reader(left, &ours, peer.cert.as_ref(), 512 * 1024 + 1)
                .await
                .is_err()
        );
    }
    #[test]
    fn pem_and_key_validation() {
        let (cert, key) = pem_identity(&"a".repeat(32));
        let (_, other_key) = pem_identity(&"b".repeat(32));
        assert!(Credentials::from_pem(&cert, key.as_bytes()).is_ok());
        assert!(Credentials::from_pem(&cert, other_key.as_bytes()).is_err());
        for bad in [
            format!("{cert}{cert}"),
            format!("{cert}{key}"),
            "x".repeat(MAX_PEM_BYTES + 1),
            "-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----".into(),
        ] {
            assert!(certificate(&bad).is_err());
        }
    }
}
