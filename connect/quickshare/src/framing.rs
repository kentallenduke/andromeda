// SPDX-License-Identifier: GPL-3.0-only

use crate::{Error, Result};
pub const MAX_FRAME: usize = 5 * 1024 * 1024;
pub const MAX_CLEARTEXT_FRAME: usize = 64 * 1024;
pub const EMPTY: Error = Error("empty frame");
pub const OVERSIZED: Error = Error("frame too large");

pub fn length(prefix: [u8; 4]) -> Result<usize> {
    let size = usize::try_from(u32::from_be_bytes(prefix)).map_err(|_| OVERSIZED)?;
    if size == 0 {
        return Err(EMPTY);
    }
    if size > MAX_FRAME {
        return Err(OVERSIZED);
    }
    Ok(size)
}
pub fn encode(data: &[u8]) -> Result<Vec<u8>> {
    let size = u32::try_from(data.len()).map_err(|_| OVERSIZED)?;
    length(size.to_be_bytes())?;
    let mut result = size.to_be_bytes().to_vec();
    result.extend_from_slice(data);
    Ok(result)
}

// Retains partial prefixes and bodies across canceled socket reads.
#[derive(Default)]
pub struct Decoder {
    prefix: Vec<u8>,
    body: Vec<u8>,
    size: Option<usize>,
}
impl Decoder {
    pub fn consume(&mut self, input: &[u8]) -> Result<(usize, Option<Vec<u8>>)> {
        self.consume_limited(input, MAX_FRAME)
    }
    pub fn consume_limited(
        &mut self,
        mut input: &[u8],
        maximum: usize,
    ) -> Result<(usize, Option<Vec<u8>>)> {
        let original = input.len();
        if self.size.is_none() {
            let needed = 4usize.saturating_sub(self.prefix.len()).min(input.len());
            let (part, rest) = input.split_at(needed);
            self.prefix.extend_from_slice(part);
            input = rest;
            if self.prefix.len() == 4 {
                let prefix = self
                    .prefix
                    .as_slice()
                    .try_into()
                    .map_err(|_| Error("invalid prefix"))?;
                let size = length(prefix)?;
                if size > maximum {
                    return Err(OVERSIZED);
                }
                self.size = Some(size);
                self.prefix.clear();
            }
        }
        if let Some(size) = self.size {
            if size > maximum {
                return Err(OVERSIZED);
            }
            let needed = size.saturating_sub(self.body.len()).min(input.len());
            let (part, rest) = input.split_at(needed);
            self.body.extend_from_slice(part);
            input = rest;
            if self.body.len() == size {
                self.size = None;
                return Ok((
                    original.saturating_sub(input.len()),
                    Some(std::mem::take(&mut self.body)),
                ));
            }
        }
        Ok((original.saturating_sub(input.len()), None))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fragmented_bounded_frames() {
        assert!(length(0u32.to_be_bytes()).is_err());
        assert!(length((MAX_FRAME as u32 + 1).to_be_bytes()).is_err());
        let mut d = Decoder::default();
        let mut complete = 0;
        for b in encode(b"abc").unwrap().chunks(1) {
            let (_, frame) = d.consume(b).unwrap();
            if let Some(frame) = frame {
                assert_eq!(frame, b"abc");
                complete += 1;
            }
        }
        assert_eq!(complete, 1);
        assert!(d.consume(&u32::MAX.to_be_bytes()).is_err());
        assert_eq!(d.body.capacity(), 0);
        assert!(crate::decode::<crate::proto::securegcm::Ukey2Message>(&[255]).is_err());
    }
    #[test]
    fn cleartext_limit_trips_on_prefix_before_buffering() {
        let mut d = Decoder::default();
        let prefix = (MAX_CLEARTEXT_FRAME as u32 + 1).to_be_bytes();
        assert!(d.consume_limited(&prefix[..2], MAX_CLEARTEXT_FRAME).is_ok());
        assert!(d
            .consume_limited(&prefix[2..], MAX_CLEARTEXT_FRAME)
            .is_err());
        assert_eq!(d.body.capacity(), 0);
        let bytes = encode(&vec![0; MAX_CLEARTEXT_FRAME]).unwrap();
        assert!(Decoder::default()
            .consume_limited(&bytes, MAX_CLEARTEXT_FRAME)
            .unwrap()
            .1
            .is_some());
        assert!(Decoder::default()
            .consume(&encode(&vec![0; MAX_CLEARTEXT_FRAME + 1]).unwrap())
            .is_ok());
    }
}
