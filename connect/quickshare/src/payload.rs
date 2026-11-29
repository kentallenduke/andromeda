// SPDX-License-Identifier: GPL-3.0-only

use crate::{
    proto::location_nearby_connections::payload_transfer_frame::{
        payload_header::PayloadType, PayloadChunk, PayloadHeader,
    },
    Error, Result,
};
use std::collections::{HashMap, HashSet};
pub const MAX_BYTES: u64 = 1024 * 1024;
pub const MAX_FILES: usize = 1000;
#[derive(Clone)]
pub struct Progress {
    pub size: u64,
    pub offset: u64,
    pub finished: bool,
}
impl Progress {
    pub fn new(size: i64) -> Result<Self> {
        Ok(Self {
            size: u64::try_from(size).map_err(|_| Error("negative size"))?,
            offset: 0,
            finished: false,
        })
    }
    pub fn advance(&mut self, header: &PayloadHeader, chunk: &PayloadChunk) -> Result<bool> {
        if u64::try_from(header.total_size()).ok() != Some(self.size) || chunk.flags() & !1 != 0 {
            return Err(Error("invalid chunk"));
        }
        let offset = u64::try_from(chunk.offset()).map_err(|_| Error("invalid chunk"))?;
        self.advance_bytes(offset, chunk.body().len(), chunk.flags() & 1 != 0)
    }
    pub fn advance_bytes(&mut self, offset: u64, len: usize, last: bool) -> Result<bool> {
        if self.finished || offset != self.offset {
            return Err(Error("invalid chunk"));
        }
        let end = self
            .offset
            .checked_add(u64::try_from(len).map_err(|_| Error("chunk too large"))?)
            .ok_or(Error("chunk too large"))?;
        if end > self.size {
            return Err(Error("chunk exceeds size"));
        }
        if last && end != self.size {
            return Err(Error("short payload"));
        }
        self.offset = end;
        self.finished = last;
        Ok(last)
    }
}
struct Buffer {
    progress: Progress,
    bytes: Vec<u8>,
}
#[derive(Default)]
pub struct Assembler {
    pending: HashMap<i64, Buffer>,
    seen: HashSet<i64>,
    declared: u64,
}
impl Assembler {
    pub fn push(
        &mut self,
        header: &PayloadHeader,
        chunk: &PayloadChunk,
    ) -> Result<Option<Vec<u8>>> {
        if header.r#type != Some(PayloadType::Bytes as i32) {
            return Err(Error("expected bytes"));
        }
        let id = header.id.ok_or(Error("missing payload id"))?;
        if !self.pending.contains_key(&id) {
            if self.seen.len() >= 1024 || self.pending.len() >= 16 || self.seen.contains(&id) {
                return Err(Error("too many payloads"));
            }
            let progress = Progress::new(header.total_size.ok_or(Error("missing payload size"))?)?;
            self.declared = self
                .declared
                .checked_add(progress.size)
                .filter(|n| *n <= MAX_BYTES)
                .ok_or(Error("bytes payloads too large"))?;
            self.seen.insert(id);
            self.pending.insert(
                id,
                Buffer {
                    progress,
                    bytes: Vec::new(),
                },
            );
        }
        let buffer = self.pending.get_mut(&id).ok_or(Error("missing payload"))?;
        let last = buffer.progress.advance(header, chunk)?;
        buffer.bytes.extend_from_slice(chunk.body());
        if last {
            Ok(Some(
                self.pending
                    .remove(&id)
                    .ok_or(Error("missing payload"))?
                    .bytes,
            ))
        } else {
            Ok(None)
        }
    }
    pub fn remaining(&self) -> u64 {
        MAX_BYTES.saturating_sub(self.declared)
    }
    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn offsets_last_sizes_and_aggregate_cap() {
        let mut h = PayloadHeader {
            id: Some(1),
            total_size: Some(3),
            r#type: Some(1),
            ..Default::default()
        };
        let mut a = Assembler::default();
        let c = PayloadChunk {
            offset: Some(0),
            flags: Some(0),
            body: Some(b"abc".to_vec()),
        };
        assert!(a.push(&h, &c).unwrap().is_none());
        assert!(a.push(&h, &c).is_err());
        let last = PayloadChunk {
            offset: Some(3),
            flags: Some(1),
            body: None,
        };
        assert_eq!(a.push(&h, &last).unwrap().unwrap(), b"abc");
        assert!(a.push(&h, &last).is_err());
        h.id = Some(2);
        h.total_size = Some(MAX_BYTES as i64);
        assert!(a.push(&h, &c).is_err());
        let mut p = Progress::new(4).unwrap();
        h.total_size = Some(4);
        assert!(p
            .advance(
                &h,
                &PayloadChunk {
                    flags: Some(1),
                    ..c.clone()
                }
            )
            .is_err());
        assert!(Progress::new(-1).is_err());
        h.total_size = Some(2);
        assert!(Assembler::default().push(&h, &c).is_err());
    }
}
