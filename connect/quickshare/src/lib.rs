// SPDX-License-Identifier: GPL-3.0-only

//! Bounded, I/O-free Nearby Share protocol, ported from rqs_lib c9ac93f5
//! (GPL-3.0, Martichou / nozwock). Wire derivations deliberately match that port.
#![deny(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::indexing_slicing,
    clippy::arithmetic_side_effects
)]
#![cfg_attr(
    test,
    allow(
        clippy::unwrap_used,
        clippy::expect_used,
        clippy::indexing_slicing,
        clippy::arithmetic_side_effects
    )
)]

pub mod ble;
pub mod bluetooth;
pub mod bwu;
pub mod coc;
pub mod crypto;
pub mod endpoint;
pub mod framing;
pub mod names;
pub mod payload;
pub mod preflight;
pub mod wire;

#[allow(clippy::all, missing_docs)]
pub mod proto {
    pub mod sharing_nearby {
        include!("proto/sharing_nearby.rs");
    }
    pub mod securemessage {
        include!("proto/securemessage.rs");
    }
    pub mod securegcm {
        include!("proto/securegcm.rs");
    }
    pub mod location_nearby_connections {
        include!("proto/location_nearby_connections.rs");
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error(pub &'static str);
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Error {}
pub type Result<T> = std::result::Result<T, Error>;
pub fn decode<T: prost::Message + Default>(data: &[u8]) -> Result<T> {
    if data.len() > framing::MAX_FRAME {
        return Err(Error("frame too large"));
    }
    T::decode(data).map_err(|_| Error("invalid protobuf"))
}
pub fn random<const N: usize>() -> Result<[u8; N]> {
    use ring::rand::SecureRandom;
    let mut bytes = [0; N];
    ring::rand::SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| Error("random failed"))?;
    Ok(bytes)
}
