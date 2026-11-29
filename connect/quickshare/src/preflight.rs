// SPDX-License-Identifier: GPL-3.0-only

//! Allocation-free protobuf occurrence limits, applied before prost builds repeated vectors.
use crate::{Error, Result};

fn varint(input: &mut &[u8]) -> Result<u64> {
    let mut result = 0u64;
    for shift in (0..70).step_by(7) {
        let (&byte, rest) = input.split_first().ok_or(Error("truncated protobuf"))?;
        *input = rest;
        if shift == 63 && byte > 1 {
            return Err(Error("invalid protobuf varint"));
        }
        result |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(result);
        }
    }
    Err(Error("invalid protobuf varint"))
}
fn take<'a>(input: &mut &'a [u8], size: usize) -> Result<&'a [u8]> {
    let bytes = input.get(..size).ok_or(Error("truncated protobuf"))?;
    *input = input.get(size..).ok_or(Error("truncated protobuf"))?;
    Ok(bytes)
}
fn count(mut input: &[u8], path: &[u32], limit: usize, total: &mut usize) -> Result<()> {
    let (&field, tail) = path.split_first().ok_or(Error("invalid protobuf path"))?;
    while !input.is_empty() {
        let key = varint(&mut input)?;
        let number = key >> 3;
        if number == 0 || number > 0x1fff_ffff {
            return Err(Error("invalid protobuf field"));
        }
        let matches = number == u64::from(field);
        if matches && tail.is_empty() {
            if *total >= limit {
                return Err(Error("too many protobuf entries"));
            }
            *total = total
                .checked_add(1)
                .ok_or(Error("protobuf count overflow"))?;
        }
        match key & 7 {
            0 => {
                varint(&mut input)?;
            }
            1 => {
                take(&mut input, 8)?;
            }
            2 => {
                let size = usize::try_from(varint(&mut input)?)
                    .map_err(|_| Error("protobuf length overflow"))?;
                let bytes = take(&mut input, size)?;
                if matches && !tail.is_empty() {
                    count(bytes, tail, limit, total)?;
                }
            }
            5 => {
                take(&mut input, 4)?;
            }
            // This protocol has no groups. Reject them rather than recurse on unknown data.
            _ => return Err(Error("unsupported protobuf wire type")),
        }
        if matches && !tail.is_empty() && key & 7 != 2 {
            return Err(Error("invalid protobuf path type"));
        }
    }
    Ok(())
}

/// Counts each path across *all* occurrences of its ancestors (prost merges duplicate messages).
/// Both recursion and work are bounded; counters and traversal allocate no memory.
pub fn check(bytes: &[u8], limits: &[(&[u32], usize)]) -> Result<()> {
    if bytes.len() > crate::framing::MAX_FRAME || limits.len() > 16 {
        return Err(Error("protobuf preflight too large"));
    }
    for &(path, limit) in limits {
        if path.is_empty() || path.len() > 16 {
            return Err(Error("invalid protobuf path"));
        }
        count(bytes, path, limit, &mut 0)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn trips_before_reading_tail_and_counts_merged_ancestors() {
        // Two empty entries are legal; the third trips before a malformed trailing varint.
        assert!(check(&[0x0a, 0, 0x0a, 0], &[(&[1], 2)]).is_ok());
        assert_eq!(
            check(&[0x0a, 0, 0x0a, 0, 0x0a, 0, 0xff], &[(&[1], 2)]),
            Err(Error("too many protobuf entries"))
        );
        assert_eq!(
            check(&[0x12, 2, 0x0a, 0, 0x12, 2, 0x0a, 0], &[(&[2, 1], 1)]),
            Err(Error("too many protobuf entries"))
        );
    }
    #[test]
    fn skips_unknown_fields_and_rejects_malformed_wire() {
        assert!(check(
            &[8, 1, 17, 0, 0, 0, 0, 0, 0, 0, 0, 29, 0, 0, 0, 0],
            &[(&[9], 1)]
        )
        .is_ok());
        for bytes in [
            &[0][..],
            &[0x0a, 10],
            &[0x0b],
            &[0xff; 10],
            &[0x0a, 0xff],
            &[0x12, 1, 0],
        ] {
            assert!(check(bytes, &[(&[2, 1], 1)]).is_err());
        }
    }
}
