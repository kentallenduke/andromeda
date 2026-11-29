use crate::{
    state::{private_dir, private_file, write_new, Store},
    Result,
};
use andromeda_connect_quickshare::random;
use rcgen::{
    CertificateParams, DistinguishedName as Name, DnType, KeyPair, PKCS_ECDSA_P256_SHA256,
};
use ring::digest::{digest, SHA256};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    crypto::{
        ring::default_provider, verify_tls12_signature, verify_tls13_signature, CryptoProvider,
    },
    server::{
        danger::{ClientCertVerified, ClientCertVerifier},
        ParsedCertificate,
    },
    sign::{CertifiedKey, SingleCertAndKey},
    ClientConfig, DigitallySignedStruct, DistinguishedName, ServerConfig, SignatureScheme,
};
use rustls_pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer, ServerName, UnixTime};
use std::{
    fs::{self, File},
    path::Path,
    sync::Arc,
};
use tokio_rustls::{TlsAcceptor, TlsConnector};

pub(super) fn fingerprint(der: &[u8]) -> String {
    hex(digest(&SHA256, der).as_ref())
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02X}")).collect()
}

pub(super) struct Identity {
    pub fingerprint: String,
    pub acceptor: TlsAcceptor,
    key: Arc<CertifiedKey>,
    provider: Arc<CryptoProvider>,
}
impl Identity {
    pub fn load(store: &Store) -> Result<Self> {
        let (cert, key) = credentials(store)?;
        let cert = CertificateDer::from_pem_slice(&cert)?;
        let key = PrivateKeyDer::from_pem_slice(&key)?;
        let provider = Arc::new(default_provider());
        let fingerprint = fingerprint(cert.as_ref());
        let key = Arc::new(CertifiedKey::from_der(vec![cert], key, &provider)?);
        key.keys_match()?;
        let server = ServerConfig::builder_with_provider(provider.clone())
            .with_safe_default_protocol_versions()?
            .with_client_cert_verifier(Arc::new(Verifier {
                provider: provider.clone(),
                pin: String::new(),
            }))
            .with_cert_resolver(Arc::new(SingleCertAndKey::from(key.clone())));
        Ok(Self {
            fingerprint,
            acceptor: TlsAcceptor::from(Arc::new(server)),
            key,
            provider,
        })
    }

    pub fn connector(&self, pin: String) -> Result<TlsConnector> {
        let config = ClientConfig::builder_with_provider(self.provider.clone())
            .with_safe_default_protocol_versions()?
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(Verifier {
                provider: self.provider.clone(),
                pin,
            }))
            .with_client_cert_resolver(Arc::new(SingleCertAndKey::from(self.key.clone())));
        Ok(TlsConnector::from(Arc::new(config)))
    }
}

fn credentials(store: &Store) -> Result<(Vec<u8>, Vec<u8>)> {
    // Enabling Quick Share has already initialized the shared identity directory.
    let dir = store.root.join("identity");
    fs::symlink_metadata(&dir)?;
    private_dir(&dir)?;
    let cert = dir.join("localsend-cert.pem");
    let key = dir.join("localsend-key.pem");
    if !cert.try_exists()? {
        // The key is durable before the certificate is published. A restart
        // between the two publications can finish with the same private key.
        let signing_key = if key.try_exists()? {
            private_file(&key)?;
            let pem = store.read_regular(&key, crate::link::MAX_PEM_BYTES)?;
            KeyPair::from_pem(std::str::from_utf8(&pem)?)?
        } else {
            let key_pair = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)?;
            publish(&dir, &key, key_pair.serialize_pem().as_bytes())?;
            key_pair
        };
        let mut params = CertificateParams::default();
        params.distinguished_name = Name::new();
        params
            .distinguished_name
            .push(DnType::CommonName, "LocalSend User");
        let certificate = params.self_signed(&signing_key)?;
        publish(&dir, &cert, certificate.pem().as_bytes())?;
    }
    private_file(&cert)?;
    private_file(&key)?;
    Ok((
        store.read_regular(&cert, crate::link::MAX_PEM_BYTES)?,
        store.read_regular(&key, crate::link::MAX_PEM_BYTES)?,
    ))
}

fn publish(dir: &Path, destination: &Path, bytes: &[u8]) -> Result<()> {
    let staging = dir.join(format!(".localsend-{}.tmp", hex(&random::<16>()?)));
    let result = (|| {
        write_new(&staging, bytes)?;
        fs::hard_link(&staging, destination)?;
        File::open(dir)?.sync_all()?;
        Ok(())
    })();
    let _ = fs::remove_file(&staging);
    result
}

// A client certificate identifies the key used for this handshake. It grants
// no trust or consent. The TLS signature must still prove possession.
#[derive(Debug)]
struct Verifier {
    provider: Arc<CryptoProvider>,
    pin: String,
}

macro_rules! handshake_signatures {
    () => {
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
                &self.provider.signature_verification_algorithms,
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
                &self.provider.signature_verification_algorithms,
            )
        }
        fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
            self.provider
                .signature_verification_algorithms
                .supported_schemes()
        }
    };
}
impl ClientCertVerifier for Verifier {
    fn client_auth_mandatory(&self) -> bool {
        false
    }
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }
    fn verify_client_cert(
        &self,
        cert: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: UnixTime,
    ) -> std::result::Result<ClientCertVerified, rustls::Error> {
        ParsedCertificate::try_from(cert)?;
        Ok(ClientCertVerified::assertion())
    }
    handshake_signatures!();
}
impl ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<ServerCertVerified, rustls::Error> {
        if fingerprint(cert.as_ref()) != self.pin {
            return Err(rustls::Error::InvalidCertificate(
                rustls::CertificateError::ApplicationVerificationFailure,
            ));
        }
        ParsedCertificate::try_from(cert)?;
        Ok(ServerCertVerified::assertion())
    }
    handshake_signatures!();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "andromeda-localsend-{}",
                crate::state::random_id().unwrap()
            ));
            crate::state::private_dir(&path).unwrap();
            Self(path)
        }
        fn store(&self) -> Store {
            let store = Store::new(self.0.clone());
            let mut state = store.load("Test".into()).unwrap();
            store.ensure_identity(&mut state).unwrap();
            store
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[test]
    fn fingerprint_is_uppercase_sha256() {
        assert_eq!(
            fingerprint(b"abc"),
            "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"
        );
    }

    #[test]
    fn identity_is_private_stable_and_recovers_a_key_without_a_certificate() {
        let fixture = Fixture::new();
        let store = fixture.store();
        let directory = fixture.0.join("identity");
        let key = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256)
            .unwrap()
            .serialize_pem();
        write_new(&directory.join("localsend-key.pem"), key.as_bytes()).unwrap();
        let first = Identity::load(&store).unwrap().fingerprint;
        assert_eq!(
            fs::read(directory.join("localsend-key.pem")).unwrap(),
            key.as_bytes()
        );
        let reopened = Store::new(fixture.0.clone());
        assert_eq!(first, Identity::load(&reopened).unwrap().fingerprint);
        assert_ne!(
            first,
            fingerprint(reopened.credentials().unwrap().cert.as_ref())
        );
        assert_eq!(
            fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        for name in ["localsend-cert.pem", "localsend-key.pem"] {
            assert_eq!(
                fs::metadata(directory.join(name))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
    }

    #[tokio::test]
    async fn register_tls_pins_server_and_client_certificate_is_optional() {
        let a = Fixture::new();
        let b = Fixture::new();
        let server = Identity::load(&a.store()).unwrap();
        let client = Identity::load(&b.store()).unwrap();
        for with_cert in [true, false] {
            let pin = server.fingerprint.clone();
            let connect = if with_cert {
                client.connector(pin).unwrap()
            } else {
                let provider = Arc::new(default_provider());
                let config = ClientConfig::builder_with_provider(provider.clone())
                    .with_safe_default_protocol_versions()
                    .unwrap()
                    .dangerous()
                    .with_custom_certificate_verifier(Arc::new(Verifier { provider, pin }))
                    .with_no_client_auth();
                TlsConnector::from(Arc::new(config))
            };
            let (a, b) = tokio::io::duplex(16 * 1024);
            let (server, client_stream) = tokio::join!(
                server.acceptor.accept(a),
                connect.connect(ServerName::try_from("127.0.0.1").unwrap(), b)
            );
            assert!(client_stream.is_ok());
            let io = server.unwrap();
            let certificate = io
                .get_ref()
                .1
                .peer_certificates()
                .and_then(|certs| certs.first());
            assert_eq!(
                certificate.map(|cert| fingerprint(cert.as_ref())),
                with_cert.then(|| client.fingerprint.clone())
            );
        }
        let (a, b) = tokio::io::duplex(16 * 1024);
        let connector = client.connector("00".repeat(32)).unwrap();
        let (_, result) = tokio::join!(
            server.acceptor.accept(a),
            connector.connect(ServerName::try_from("127.0.0.1").unwrap(), b)
        );
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn wrong_send_pin_is_refused_before_any_http_request() {
        use super::super::client::{connect_tls, post};
        use http_body_util::Full;
        use hyper::{body::Bytes, server::conn::http1, service::service_fn, Request, Response};
        use hyper_util::rt::TokioIo;
        use std::{cell::Cell, convert::Infallible};

        let a = Fixture::new();
        let b = Fixture::new();
        let server = Identity::load(&a.store()).unwrap();
        let client = Identity::load(&b.store()).unwrap();
        let peer = "127.0.0.1:53317".parse().unwrap();
        for (pin, expected) in [(server.fingerprint.clone(), true), ("00".repeat(32), false)] {
            let requests = Cell::new(0);
            let (a, b) = tokio::io::duplex(16 * 1024);
            let (result, ()) = tokio::join!(
                async {
                    let stream = connect_tls(&client, peer, pin, b).await?;
                    let request = Request::post("/api/localsend/v2/prepare-upload")
                        .header("host", peer.to_string())
                        .header("connection", "close")
                        .body(Full::<Bytes>::default())?;
                    post(stream, request, async |response| Ok(response.status())).await
                },
                async {
                    if let Ok(stream) = server.acceptor.accept(a).await {
                        let service = service_fn(|_| async {
                            requests.set(requests.get() + 1);
                            Ok::<_, Infallible>(Response::new(Full::<Bytes>::default()))
                        });
                        let _ = http1::Builder::new()
                            .serve_connection(TokioIo::new(stream), service)
                            .await;
                    }
                }
            );
            if expected {
                assert_eq!(result.unwrap(), 200);
                assert_eq!(requests.get(), 1);
            } else {
                assert_eq!(requests.get(), 0);
                let error = result.unwrap_err();
                let error = error.downcast_ref::<std::io::Error>().unwrap();
                assert!(matches!(
                    error
                        .get_ref()
                        .and_then(|error| error.downcast_ref::<rustls::Error>()),
                    Some(rustls::Error::InvalidCertificate(
                        rustls::CertificateError::ApplicationVerificationFailure
                    ))
                ));
            }
        }
    }
}
