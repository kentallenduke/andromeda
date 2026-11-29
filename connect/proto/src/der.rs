//! Small, bounded X.509 field reader. This does not establish certificate trust;
//! rustls verifies possession of its key, and the daemon compares the pinned DER.
use crate::ProtoError;
type Result<T> = std::result::Result<T, ProtoError>;
fn invalid() -> ProtoError {
    ProtoError::InvalidIdentity("invalid certificate DER")
}

struct Reader<'a>(&'a [u8]);
struct Field<'a> {
    tag: u8,
    value: &'a [u8],
    encoded: &'a [u8],
}
impl<'a> Reader<'a> {
    fn next(&mut self) -> Result<Field<'a>> {
        let original = self.0;
        let (&tag, rest) = self.0.split_first().ok_or_else(invalid)?;
        let (&first, mut rest) = rest.split_first().ok_or_else(invalid)?;
        if tag & 0x1f == 0x1f {
            return Err(invalid());
        }
        let len = if first < 128 {
            first as usize
        } else {
            let count = (first & 127) as usize;
            if count == 0 || count > 3 || rest.len() < count || rest[0] == 0 {
                return Err(invalid());
            }
            let size = rest[..count]
                .iter()
                .fold(0usize, |n, b| (n << 8) | *b as usize);
            rest = &rest[count..];
            if size < 128 {
                return Err(invalid());
            }
            size
        };
        if rest.len() < len {
            return Err(invalid());
        }
        let value = &rest[..len];
        self.0 = &rest[len..];
        Ok(Field {
            tag,
            value,
            encoded: &original[..original.len() - self.0.len()],
        })
    }
    fn field(&mut self, tag: u8) -> Result<Field<'a>> {
        let f = self.next()?;
        if f.tag != tag {
            return Err(invalid());
        }
        Ok(f)
    }
    fn end(&self) -> Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(invalid())
        }
    }
}

pub struct CertificateFields<'a> {
    pub common_name: &'a str,
    pub spki: &'a [u8],
}
pub fn certificate_fields(der: &[u8]) -> Result<CertificateFields<'_>> {
    if der.len() > 16 * 1024 {
        return Err(invalid());
    }
    let mut input = Reader(der);
    let mut certificate = Reader(input.field(0x30)?.value);
    input.end()?;
    let mut tbs = Reader(certificate.field(0x30)?.value);
    certificate.field(0x30)?;
    certificate.field(0x03)?;
    certificate.end()?;
    if tbs.0.first() == Some(&0xa0) {
        let mut version = Reader(tbs.field(0xa0)?.value);
        version.field(0x02)?;
        version.end()?;
    }
    tbs.field(0x02)?; // serial
    tbs.field(0x30)?; // signature
    tbs.field(0x30)?; // issuer
    tbs.field(0x30)?; // validity
    let mut subject = Reader(tbs.field(0x30)?.value);
    let mut cn = None;
    while !subject.0.is_empty() {
        let mut set = Reader(subject.field(0x31)?.value);
        while !set.0.is_empty() {
            let mut attribute = Reader(set.field(0x30)?.value);
            let oid = attribute.field(0x06)?;
            let value = attribute.next()?;
            attribute.end()?;
            if oid.value == [0x55, 0x04, 0x03] {
                if cn.is_some() || !matches!(value.tag, 0x0c | 0x13 | 0x16) {
                    return Err(invalid());
                }
                cn = Some(std::str::from_utf8(value.value).map_err(|_| invalid())?);
            }
        }
    }
    let spki = tbs.field(0x30)?;
    let mut public_key = Reader(spki.value);
    public_key.field(0x30)?;
    public_key.field(0x03)?;
    public_key.end()?;
    while !tbs.0.is_empty() {
        // optional unique ids and extensions
        if !matches!(tbs.next()?.tag, 0x81 | 0x82 | 0xa3) {
            return Err(invalid());
        }
    }
    Ok(CertificateFields {
        common_name: cn.ok_or_else(invalid)?,
        spki: spki.encoded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tlv(tag: u8, value: &[u8]) -> Vec<u8> {
        assert!(value.len() < 128);
        [vec![tag, value.len() as u8], value.to_vec()].concat()
    }
    fn cert(cn: &[u8]) -> (Vec<u8>, Vec<u8>) {
        let name = tlv(
            0x30,
            &tlv(
                0x31,
                &tlv(0x30, &[tlv(6, &[0x55, 4, 3]), tlv(0x0c, cn)].concat()),
            ),
        );
        let spki = tlv(0x30, &[tlv(0x30, &[]), tlv(3, &[0, 1, 2, 3])].concat());
        let tbs = tlv(
            0x30,
            &[
                tlv(2, &[1]),
                tlv(0x30, &[]),
                tlv(0x30, &[]),
                tlv(0x30, &[]),
                name,
                spki.clone(),
            ]
            .concat(),
        );
        (
            tlv(0x30, &[tbs, tlv(0x30, &[]), tlv(3, &[0])].concat()),
            spki,
        )
    }
    #[test]
    fn extracts_exact_spki_and_subject_cn() {
        let (der, spki) = cert(b"subject");
        let fields = certificate_fields(&der).unwrap();
        assert_eq!(fields.common_name, "subject");
        assert_eq!(fields.spki, spki);
        for n in 0..der.len() {
            assert!(certificate_fields(&der[..n]).is_err());
        }
        assert!(certificate_fields(&[der, vec![0]].concat()).is_err());
        assert!(certificate_fields(&cert(b"\xff").0).is_err());
    }
    #[test]
    fn rejects_bad_lengths_and_tags_without_panicking() {
        for bytes in [
            vec![0x30, 0x80],
            vec![0x30, 0x84, 0xff, 0xff, 0xff, 0xff],
            vec![0x30, 0x81, 0x01, 0],
            vec![0x30, 0x82, 0, 128],
            vec![0x1f, 0],
            vec![0; 16385],
        ] {
            assert!(certificate_fields(&bytes).is_err());
        }
    }
}
