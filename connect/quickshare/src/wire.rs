// SPDX-License-Identifier: GPL-3.0-only

use crate::{
    decode,
    endpoint::Endpoint,
    proto::{location_nearby_connections as n, sharing_nearby as s},
    Error, Result,
};
use prost::Message;
pub fn offline(v1: n::V1Frame) -> n::OfflineFrame {
    n::OfflineFrame {
        version: Some(1),
        v1: Some(v1),
    }
}
pub fn parse_offline(bytes: &[u8]) -> Result<n::V1Frame> {
    crate::preflight::check(bytes, &[(&[2, 5, 2, 3, 3], crate::bwu::MAX_CANDIDATES)])?;
    let f: n::OfflineFrame = decode(bytes)?;
    if f.version != Some(1) {
        return Err(Error("invalid version"));
    }
    f.v1.ok_or(Error("missing frame"))
}
pub fn sharing(v1: s::V1Frame) -> s::Frame {
    s::Frame {
        version: Some(1),
        v1: Some(v1),
    }
}
pub fn parse_sharing(bytes: &[u8]) -> Result<s::V1Frame> {
    if u64::try_from(bytes.len()).map_err(|_| Error("bytes too large"))? > crate::payload::MAX_BYTES
    {
        return Err(Error("bytes too large"));
    }
    // Frame.v1.introduction; no apps or contact certificates in receive-only 2A.
    crate::preflight::check(
        bytes,
        &[
            (&[2, 2, 1], crate::payload::MAX_FILES),
            (&[2, 2, 2], 1),
            (&[2, 2, 4], 1),
            (&[2, 2, 5], 0),
            (&[2, 6, 1], 0),
        ],
    )?;
    let f: s::Frame = decode(bytes)?;
    if f.version != Some(1) {
        return Err(Error("invalid version"));
    }
    f.v1.ok_or(Error("missing sharing frame"))
}
pub fn connection_request(endpoint: &Endpoint, id: [u8; 4]) -> Result<n::OfflineFrame> {
    Ok(offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::ConnectionRequest.into()),
        connection_request: Some(n::ConnectionRequestFrame {
            endpoint_id: Some(String::from_utf8(id.to_vec()).map_err(|_| Error("invalid id"))?),
            endpoint_name: Some(endpoint.name.as_bytes().to_vec()),
            endpoint_info: Some(endpoint.encode()?),
            mediums: vec![n::connection_request_frame::Medium::WifiLan.into()],
            ..Default::default()
        }),
        ..Default::default()
    }))
}
pub fn connection_response() -> n::OfflineFrame {
    offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::ConnectionResponse.into()),
        connection_response: Some(n::ConnectionResponseFrame {
            response: Some(n::connection_response_frame::ResponseStatus::Accept.into()),
            os_info: Some(n::OsInfo {
                r#type: Some(n::os_info::OsType::Linux.into()),
            }),
            ..Default::default()
        }),
        ..Default::default()
    })
}
pub fn paired_key() -> Result<s::Frame> {
    Ok(sharing(s::V1Frame {
        r#type: Some(s::v1_frame::FrameType::PairedKeyEncryption.into()),
        paired_key_encryption: Some(s::PairedKeyEncryptionFrame {
            secret_id_hash: Some(crate::random::<6>()?.to_vec()),
            signed_data: Some(crate::random::<72>()?.to_vec()),
            ..Default::default()
        }),
        ..Default::default()
    }))
}
pub fn paired_result() -> s::Frame {
    sharing(s::V1Frame {
        r#type: Some(s::v1_frame::FrameType::PairedKeyResult.into()),
        paired_key_result: Some(s::PairedKeyResultFrame {
            status: Some(s::paired_key_result_frame::Status::Unable.into()),
        }),
        ..Default::default()
    })
}
pub fn response(status: s::connection_response_frame::Status) -> s::Frame {
    sharing(s::V1Frame {
        r#type: Some(s::v1_frame::FrameType::Response.into()),
        connection_response: Some(s::ConnectionResponseFrame {
            status: Some(status.into()),
        }),
        ..Default::default()
    })
}
pub fn cancel() -> s::Frame {
    sharing(s::V1Frame {
        r#type: Some(s::v1_frame::FrameType::Cancel.into()),
        ..Default::default()
    })
}
pub fn keepalive(ack: bool) -> n::OfflineFrame {
    offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::KeepAlive.into()),
        keep_alive: Some(n::KeepAliveFrame { ack: Some(ack) }),
        ..Default::default()
    })
}
pub fn disconnect() -> n::OfflineFrame {
    offline(n::V1Frame {
        r#type: Some(n::v1_frame::FrameType::Disconnection.into()),
        disconnection: Some(n::DisconnectionFrame::default()),
        ..Default::default()
    })
}
pub fn bytes_frames(frame: &s::Frame) -> Result<[n::OfflineFrame; 2]> {
    let body = frame.encode_to_vec();
    let size = i64::try_from(body.len()).map_err(|_| Error("bytes too large"))?;
    let id = i64::from_be_bytes(crate::random::<8>()?);
    let header = n::payload_transfer_frame::PayloadHeader {
        id: Some(id),
        r#type: Some(n::payload_transfer_frame::payload_header::PayloadType::Bytes.into()),
        total_size: Some(size),
        is_sensitive: Some(false),
        ..Default::default()
    };
    let chunk = |offset, flags, body| {
        offline(n::V1Frame {
            r#type: Some(n::v1_frame::FrameType::PayloadTransfer.into()),
            payload_transfer: Some(n::PayloadTransferFrame {
                packet_type: Some(n::payload_transfer_frame::PacketType::Data.into()),
                payload_header: Some(header.clone()),
                payload_chunk: Some(n::payload_transfer_frame::PayloadChunk {
                    offset: Some(offset),
                    flags: Some(flags),
                    body: Some(body),
                }),
                ..Default::default()
            }),
            ..Default::default()
        })
    };
    Ok([chunk(0, 0, body), chunk(size, 1, Vec::new())])
}

#[cfg(test)]
mod tests {
    use super::*;
    fn field(number: u32, bytes: &[u8]) -> Vec<u8> {
        let mut encoded = Vec::new();
        prost::encoding::encode_key(
            number,
            prost::encoding::WireType::LengthDelimited,
            &mut encoded,
        );
        prost::encoding::encode_varint(bytes.len() as u64, &mut encoded);
        encoded.extend_from_slice(bytes);
        encoded
    }
    #[test]
    fn lan_candidate_preflight_bounds_allocations_across_merged_messages() {
        // OfflineFrame.v1.bwu.path.lan.candidates; the counter covers
        // duplicate ancestors, before prost merges or allocates the vector.
        let candidates = field(3, &[]).repeat(crate::bwu::MAX_CANDIDATES);
        let first = field(2, &field(5, &field(2, &field(3, &candidates))));
        let second = field(2, &field(5, &field(2, &field(3, &field(3, &[])))));
        assert_eq!(
            parse_offline(&[first, second].concat()),
            Err(Error("too many protobuf entries"))
        );
    }
    #[test]
    fn sharing_metadata_preflight_before_prost_and_across_duplicate_messages() {
        for (number, limit) in [(1, 1000), (2, 1), (4, 1), (5, 0)] {
            let entries = field(number, &[]).repeat(limit + 1);
            let frame = field(2, &field(2, &entries));
            assert_eq!(
                parse_sharing(&frame),
                Err(Error("too many protobuf entries"))
            );
            if limit > 0 {
                // Prost merges optional message occurrences; the budget must be shared.
                let first = field(2, &field(2, &field(number, &[]).repeat(limit)));
                let second = field(2, &field(2, &field(number, &[])));
                assert_eq!(
                    parse_sharing(&[first, second].concat()),
                    Err(Error("too many protobuf entries"))
                );
            }
        }
        // Even on a non-introduction frame, certificates cannot allocate an unsupported vector.
        assert_eq!(
            parse_sharing(&field(2, &field(6, &field(1, &[])))),
            Err(Error("too many protobuf entries"))
        );
        let frame = sharing(s::V1Frame {
            introduction: Some(s::IntroductionFrame {
                file_metadata: vec![s::FileMetadata::default(); 1000],
                ..Default::default()
            }),
            ..Default::default()
        });
        assert!(parse_sharing(&frame.encode_to_vec()).is_ok());
    }
}
