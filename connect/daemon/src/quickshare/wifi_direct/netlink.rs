//! Read-only kernel checks for the temporary station in this network namespace.
use super::station::Lease;
use libc::{
    AF_INET, AF_UNSPEC, NETLINK_ROUTE, NLMSG_DONE, NLMSG_ERROR, NLMSG_OVERRUN, NLM_F_DUMP,
    NLM_F_REQUEST, RTA_DST, RTA_TABLE, RTMGRP_IPV4_IFADDR, RTMGRP_LINK, RTM_DELADDR, RTM_DELLINK,
    RTM_GETADDR, RTM_GETLINK, RTM_GETROUTE, RTM_GETRULE, RTM_NEWADDR, RTM_NEWLINK, RTM_NEWROUTE,
    RTM_NEWRULE,
};
use std::{
    io,
    net::Ipv4Addr,
    num::NonZeroU32,
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
};
use tokio::io::unix::AsyncFd;

// Linux UAPI fields not available in all vendored libc versions.
const DUMP_INTERRUPTED: u16 = 16;
const FRA_TABLE: u16 = 15;
const IFA_LOCAL: u16 = 2;
const IFLA_MASTER: u16 = 10;
const IFLA_OPERSTATE: u16 = 16;
const IFLA_LINKINFO: u16 = 18;
const IF_OPER_NOTPRESENT: u8 = 1;
const IF_OPER_DOWN: u8 = 2;
const IFLA_INFO_KIND: u16 = 1;
const IFLA_INFO_DATA: u16 = 2;
const IFLA_VRF_TABLE: u16 = 1;
const LOCAL_TABLE: u32 = 255;
const HEADER_LEN: usize = 16;
const ROUTE_LEN: usize = 12; // rtmsg and fib_rule_hdr
const LINK_LEN: usize = 16; // ifinfomsg
const ADDRESS_LEN: usize = 8; // ifaddrmsg

fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "invalid routing response")
}

fn bytes_at<const N: usize>(bytes: &[u8], offset: usize) -> io::Result<[u8; N]> {
    bytes
        .get(offset..)
        .and_then(|tail| tail.get(..N))
        .ok_or_else(invalid)?
        .try_into()
        .map_err(|_| invalid())
}

fn u16_at(bytes: &[u8], offset: usize) -> io::Result<u16> {
    Ok(u16::from_ne_bytes(bytes_at(bytes, offset)?))
}

fn u32_at(bytes: &[u8], offset: usize) -> io::Result<u32> {
    Ok(u32::from_ne_bytes(bytes_at(bytes, offset)?))
}

fn record<'a>(bytes: &mut &'a [u8], length: usize, header: usize) -> io::Result<&'a [u8]> {
    let body = bytes.get(header..length).ok_or_else(invalid)?;
    let aligned = length.checked_next_multiple_of(4).ok_or_else(invalid)?;
    *bytes = bytes.get(aligned.min(bytes.len())..).ok_or_else(invalid)?;
    Ok(body)
}

fn attr(mut bytes: &[u8], kind: u16) -> io::Result<Option<&[u8]>> {
    while !bytes.is_empty() {
        let length = u16_at(bytes, 0)?.into();
        let name = u16_at(bytes, 2)? & 0x3fff;
        let data = record(&mut bytes, length, 4)?;
        if name == kind {
            return Ok(Some(data));
        }
    }
    Ok(None)
}

fn table(data: &[u8], kind: u16) -> io::Result<u32> {
    let attributes = data.get(ROUTE_LEN..).ok_or_else(invalid)?;
    match attr(attributes, kind)? {
        Some(value) => u32_at(value, 0),
        None => Ok(u32::from(*data.get(4).ok_or_else(invalid)?)),
    }
}

fn contains_address(data: &[u8], address: Ipv4Addr) -> io::Result<bool> {
    if table(data, RTA_TABLE)? != LOCAL_TABLE || data.first() != Some(&(AF_INET as u8)) {
        return Ok(false);
    }
    let prefix = *data.get(1).ok_or_else(invalid)?;
    let shift = 32u32.checked_sub(u32::from(prefix)).ok_or_else(invalid)?;
    let destination = match attr(data.get(ROUTE_LEN..).ok_or_else(invalid)?, RTA_DST)? {
        Some(bytes) => u32::from_be_bytes(bytes.try_into().map_err(|_| invalid())?),
        None if prefix == 0 => 0,
        None => return Err(invalid()),
    };
    let mask = u32::MAX.checked_shl(shift).unwrap_or(0);
    Ok(u32::from(address) & mask == destination & mask)
}

struct RouteSocket(AsyncFd<OwnedFd>);

impl RouteSocket {
    fn new(groups: u32) -> io::Result<Self> {
        // SAFETY: these are Linux netlink socket arguments. The returned descriptor is owned.
        let fd = unsafe {
            libc::socket(
                libc::AF_NETLINK,
                libc::SOCK_RAW | libc::SOCK_CLOEXEC | libc::SOCK_NONBLOCK,
                NETLINK_ROUTE,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        let mut address: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
        address.nl_family = libc::AF_NETLINK as _;
        address.nl_groups = groups;
        // SAFETY: address is an initialized sockaddr_nl; the kernel assigns our port ID.
        if unsafe {
            libc::bind(
                fd.as_raw_fd(),
                (&raw const address).cast(),
                size_of::<libc::sockaddr_nl>() as _,
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        address.nl_groups = 0;
        // SAFETY: port ID zero with no groups is the kernel peer.
        if unsafe {
            libc::connect(
                fd.as_raw_fd(),
                (&raw const address).cast(),
                size_of::<libc::sockaddr_nl>() as _,
            )
        } < 0
        {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: OwnedFd uniquely owns the nonblocking socket for the registration.
        Ok(Self(unsafe { AsyncFd::register(fd)? }))
    }

    async fn request(&self, kind: u16, dump: bool, body: &[u8]) -> io::Result<()> {
        let length = HEADER_LEN
            .checked_add(body.len())
            .and_then(|len| u32::try_from(len).ok())
            .ok_or_else(invalid)?;
        let flags = NLM_F_REQUEST | if dump { NLM_F_DUMP } else { 0 };
        let mut request = Vec::with_capacity(length as usize);
        request.extend(length.to_ne_bytes());
        request.extend(kind.to_ne_bytes());
        request.extend((flags as u16).to_ne_bytes());
        request.extend(1u32.to_ne_bytes()); // One request per socket.
        request.extend(0u32.to_ne_bytes()); // Port ID is assigned by the kernel.
        request.extend(body);
        let sent = self
            .0
            .async_io(tokio::io::Interest::WRITABLE, |fd| {
                // SAFETY: the byte slice remains valid for the send.
                let count = unsafe {
                    libc::send(fd.as_raw_fd(), request.as_ptr().cast(), request.len(), 0)
                };
                if count < 0 {
                    Err(io::Error::last_os_error())
                } else {
                    Ok(count as usize)
                }
            })
            .await?;
        if sent != request.len() {
            return Err(invalid());
        }
        Ok(())
    }

    async fn receive(&self, buffer: &mut [u8]) -> io::Result<usize> {
        self.0
            .async_io(tokio::io::Interest::READABLE, |fd| {
                let mut sender: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
                let mut length = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
                // SAFETY: receive writes only into the provided buffer and sockaddr_nl.
                let count = unsafe {
                    libc::recvfrom(
                        fd.as_raw_fd(),
                        buffer.as_mut_ptr().cast(),
                        buffer.len(),
                        libc::MSG_TRUNC,
                        (&raw mut sender).cast(),
                        &mut length,
                    )
                };
                if count < 0 {
                    return Err(io::Error::last_os_error());
                }
                if count == 0
                    || count as usize > buffer.len()
                    || sender.nl_pid != 0
                    || length as usize != size_of::<libc::sockaddr_nl>()
                    || sender.nl_family != libc::AF_NETLINK as u16
                {
                    return Err(invalid());
                }
                Ok(count as usize)
            })
            .await
    }
}

async fn lookup(
    request: u16,
    response: u16,
    is_dump: bool,
    body: &[u8],
    mut matches: impl FnMut(&[u8]) -> io::Result<bool>,
) -> io::Result<bool> {
    let socket = RouteSocket::new(0)?;
    socket.request(request, is_dump, body).await?;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        let count = socket.receive(&mut buffer).await?;
        let mut bytes = buffer.get(..count).ok_or_else(invalid)?;
        while !bytes.is_empty() {
            let length = u32_at(bytes, 0)? as usize;
            let kind = u16_at(bytes, 4)?;
            let flags = u16_at(bytes, 6)?;
            if u32_at(bytes, 8)? != 1 || flags & DUMP_INTERRUPTED != 0 {
                return Err(invalid());
            }
            let data = record(&mut bytes, length, HEADER_LEN)?;
            match i32::from(kind) {
                NLMSG_DONE | NLMSG_ERROR => {
                    let status = u32_at(data, 0)? as i32;
                    if status != 0 {
                        return Err(io::Error::from_raw_os_error(status.saturating_neg()));
                    }
                    return Ok(false);
                }
                _ if kind == response => {
                    let found = matches(data)?;
                    if found || !is_dump {
                        return Ok(found);
                    }
                }
                _ => return Err(invalid()),
            }
        }
    }
}

pub(super) async fn table_empty(number: u32) -> io::Result<bool> {
    let request = [AF_UNSPEC as u8; ROUTE_LEN];
    Ok(!lookup(RTM_GETROUTE, RTM_NEWROUTE, true, &request, |data| {
        Ok(table(data, RTA_TABLE)? == number)
    })
    .await?
        && !lookup(RTM_GETRULE, RTM_NEWRULE, true, &request, |data| {
            Ok(table(data, FRA_TABLE)? == number)
        })
        .await?)
}

pub(super) async fn in_local_table(address: Ipv4Addr) -> io::Result<bool> {
    let mut request = [0; ROUTE_LEN];
    request[0] = AF_INET as u8;
    lookup(RTM_GETROUTE, RTM_NEWROUTE, true, &request, |data| {
        contains_address(data, address)
    })
    .await
}

fn address_matches(
    data: &[u8],
    index: NonZeroU32,
    address: Ipv4Addr,
    prefix: u32,
) -> io::Result<bool> {
    let attributes = data.get(ADDRESS_LEN..).ok_or_else(invalid)?;
    Ok(data.first() == Some(&(AF_INET as u8))
        && data.get(1).copied().map(u32::from) == Some(prefix)
        && u32_at(data, 4)? == index.get()
        && attr(attributes, IFA_LOCAL)? == Some(address.octets().as_slice()))
}

pub(super) async fn has_address(
    index: NonZeroU32,
    address: Ipv4Addr,
    prefix: u32,
) -> io::Result<bool> {
    let mut request = [0; ADDRESS_LEN];
    request[0] = AF_INET as u8;
    lookup(RTM_GETADDR, RTM_NEWADDR, true, &request, |data| {
        address_matches(data, index, address, prefix)
    })
    .await
}

async fn link(index: NonZeroU32, check: impl FnMut(&[u8]) -> io::Result<bool>) -> io::Result<bool> {
    let mut request = [0; LINK_LEN];
    request[4..8].copy_from_slice(&index.get().to_ne_bytes());
    lookup(RTM_GETLINK, RTM_NEWLINK, false, &request, check).await
}

fn master_matches(data: &[u8], master: NonZeroU32) -> io::Result<bool> {
    let attributes = data.get(LINK_LEN..).ok_or_else(invalid)?;
    Ok(attr(attributes, IFLA_MASTER)?
        .map(|value| u32_at(value, 0))
        .transpose()?
        == Some(master.get()))
}

pub(super) async fn has_master(index: NonZeroU32, master: NonZeroU32) -> io::Result<bool> {
    link(index, |data| master_matches(data, master)).await
}

fn vrf_matches(data: &[u8], number: u32) -> io::Result<bool> {
    let attributes = data.get(LINK_LEN..).ok_or_else(invalid)?;
    let Some(info) = attr(attributes, IFLA_LINKINFO)? else {
        return Ok(false);
    };
    if attr(info, IFLA_INFO_KIND)? != Some(b"vrf\0") {
        return Ok(false);
    }
    let Some(data) = attr(info, IFLA_INFO_DATA)? else {
        return Ok(false);
    };
    Ok(attr(data, IFLA_VRF_TABLE)?
        .map(|value| u32_at(value, 0))
        .transpose()?
        == Some(number))
}

pub(super) async fn is_vrf(index: NonZeroU32, number: u32) -> io::Result<bool> {
    link(index, |data| vrf_matches(data, number)).await
}

fn station_change(kind: u16, data: &[u8], lease: Lease) -> io::Result<bool> {
    match kind {
        RTM_NEWLINK
            if u32_at(data, 4)? == lease.index.get()
                && data.first() == Some(&(AF_UNSPEC as u8)) =>
        {
            // Kernel link notifications include the current master when attached.
            let attributes = data.get(LINK_LEN..).ok_or_else(invalid)?;
            let state = attr(attributes, IFLA_OPERSTATE)?
                .map(|value| value.first().copied().ok_or_else(invalid))
                .transpose()?;
            Ok(!master_matches(data, lease.master)?
                || matches!(state, Some(IF_OPER_DOWN | IF_OPER_NOTPRESENT)))
        }
        RTM_DELLINK => Ok(u32_at(data, 4)? == lease.index.get()),
        RTM_NEWADDR | RTM_DELADDR
            if u32_at(data, 4)? == lease.index.get() && data.first() == Some(&(AF_INET as u8)) =>
        {
            let matches = address_matches(data, lease.index, lease.source, lease.prefix)?;
            Ok(matches == (kind == RTM_DELADDR))
        }
        kind if i32::from(kind) == NLMSG_OVERRUN => Err(invalid()),
        _ => Ok(false),
    }
}

fn change(bytes: &[u8], lease: Lease) -> io::Result<bool> {
    let mut bytes = bytes;
    while !bytes.is_empty() {
        let length = u32_at(bytes, 0)? as usize;
        let kind = u16_at(bytes, 4)?;
        let data = record(&mut bytes, length, HEADER_LEN)?;
        if station_change(kind, data, lease)? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) struct LinkWatch(RouteSocket);

impl LinkWatch {
    pub(super) fn new() -> io::Result<Self> {
        Ok(Self(RouteSocket::new(
            (RTMGRP_LINK | RTMGRP_IPV4_IFADDR) as u32,
        )?))
    }

    pub(super) async fn changed(&self, lease: Lease) {
        let mut buffer = vec![0; 64 * 1024];
        // ENOBUFS, truncation or a malformed message means the watch lost coverage.
        while let Ok(count) = self.0.receive(&mut buffer).await {
            let Some(bytes) = buffer.get(..count) else {
                return;
            };
            if !matches!(change(bytes, lease), Ok(false)) {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn attribute(kind: u16, data: &[u8]) -> Vec<u8> {
        let length = 4 + data.len();
        let mut bytes = vec![0; length.next_multiple_of(4)];
        bytes[..2].copy_from_slice(&(length as u16).to_ne_bytes());
        bytes[2..4].copy_from_slice(&kind.to_ne_bytes());
        bytes[4..length].copy_from_slice(data);
        bytes
    }

    #[test]
    fn master_and_vrf_are_verified_from_kernel_attributes() {
        let mut link = vec![0; LINK_LEN];
        let master = NonZeroU32::new(5).unwrap();
        assert!(!master_matches(&link, master).unwrap());
        link.extend(attribute(IFLA_MASTER, &4u32.to_ne_bytes()));
        assert!(!master_matches(&link, master).unwrap());
        assert!(master_matches(&link, NonZeroU32::new(4).unwrap()).unwrap());

        let mut controller = vec![0; LINK_LEN];
        controller.extend_from_slice(&24u16.to_ne_bytes());
        controller.extend_from_slice(&IFLA_LINKINFO.to_ne_bytes());
        controller.extend(attribute(IFLA_INFO_KIND, b"vrf\0"));
        controller.extend_from_slice(&12u16.to_ne_bytes());
        controller.extend_from_slice(&IFLA_INFO_DATA.to_ne_bytes());
        controller.extend(attribute(IFLA_VRF_TABLE, &30561u32.to_ne_bytes()));
        assert!(vrf_matches(&controller, 30561).unwrap());
        assert!(!vrf_matches(&controller, 30562).unwrap());
    }

    #[test]
    fn routes_and_rules_decode_extended_table_ids() {
        for kind in [RTA_TABLE, FRA_TABLE] {
            let mut data = vec![0; ROUTE_LEN];
            data[4] = 252;
            assert_eq!(table(&data, kind).unwrap(), 252);
            data.extend(attribute(kind, &30561u32.to_ne_bytes()));
            assert_eq!(table(&data, kind).unwrap(), 30561);
            assert!(table(&data[..data.len() - 1], kind).is_err());
        }
    }

    #[test]
    fn local_route_checks_cover_the_lease_address() {
        let mut data = vec![0; ROUTE_LEN];
        data[0] = AF_INET as u8;
        data[1] = 24;
        data[4] = LOCAL_TABLE as u8;
        data.extend(attribute(RTA_DST, &[192, 168, 1, 0]));
        assert!(contains_address(&data, Ipv4Addr::new(192, 168, 1, 3)).unwrap());
        assert!(!contains_address(&data, Ipv4Addr::new(192, 168, 2, 3)).unwrap());
        data[4] = 254;
        assert!(!contains_address(&data, Ipv4Addr::new(192, 168, 1, 3)).unwrap());
    }

    #[test]
    fn source_address_must_still_be_on_the_same_index_and_prefix() {
        let address = Ipv4Addr::new(192, 168, 49, 2);
        let index = NonZeroU32::new(4).unwrap();
        let other = NonZeroU32::new(5).unwrap();
        let mut entry = vec![0; ADDRESS_LEN];
        entry[0] = AF_INET as u8;
        entry[1] = 24;
        entry[4..].copy_from_slice(&index.get().to_ne_bytes());
        entry.extend(attribute(IFA_LOCAL, &address.octets()));

        assert!(address_matches(&entry, index, address, 24).unwrap());
        assert!(!address_matches(&entry, other, address, 24).unwrap());
        assert!(!address_matches(&entry, index, address, 25).unwrap());
        assert!(!address_matches(&entry, index, Ipv4Addr::LOCALHOST, 24).unwrap());
    }

    #[test]
    fn watch_ignores_churn_and_detects_lease_changes() {
        let lease = Lease {
            index: NonZeroU32::new(9).unwrap(),
            master: NonZeroU32::new(8).unwrap(),
            source: Ipv4Addr::new(192, 168, 49, 2),
            prefix: 24,
        };
        let check = |kind: u16, mut data: Vec<u8>, expected| {
            for (index, expected) in [(9u32, expected), (10u32, false)] {
                data[4..8].copy_from_slice(&index.to_ne_bytes());
                let mut bytes = vec![0; HEADER_LEN];
                let length = (HEADER_LEN + data.len()) as u32;
                bytes[..4].copy_from_slice(&length.to_ne_bytes());
                bytes[4..6].copy_from_slice(&kind.to_ne_bytes());
                bytes.extend_from_slice(&data);
                assert_eq!(
                    change(&bytes, lease).unwrap(),
                    expected,
                    "kind {kind}, {data:?}"
                );
            }
        };
        let link = vec![0; LINK_LEN];
        check(RTM_DELLINK, link.clone(), true);
        check(RTM_NEWLINK, link.clone(), true); // detached from the VRF
        for (master, state, expected) in [
            (8u32, 6, false),
            (8, 5, false),
            (8, 0, false),
            (8, IF_OPER_DOWN, true),
            (8, IF_OPER_NOTPRESENT, true),
            (7, 6, true),
        ] {
            let mut link = link.clone();
            link[8..12].copy_from_slice(&(libc::IFF_PROMISC as u32).to_ne_bytes());
            link.extend(attribute(IFLA_MASTER, &master.to_ne_bytes()));
            link.extend(attribute(IFLA_OPERSTATE, &[state]));
            check(RTM_NEWLINK, link, expected);
        }
        for (family, prefix, address, same) in [
            (AF_INET, 24, lease.source, true),
            (AF_INET, 25, lease.source, false),
            (AF_INET, 24, Ipv4Addr::LOCALHOST, false),
            (libc::AF_INET6, 24, lease.source, false),
        ] {
            let mut data = vec![0; ADDRESS_LEN];
            data[0] = family as u8;
            data[1] = prefix;
            data.extend(attribute(IFA_LOCAL, &address.octets()));
            check(RTM_NEWADDR, data.clone(), family == AF_INET && !same);
            check(RTM_DELADDR, data, same);
        }
    }

    #[tokio::test]
    async fn kernel_dumps_can_be_read_without_changing_the_host() {
        let index = NonZeroU32::new(unsafe { libc::if_nametoindex(c"lo".as_ptr()) }).unwrap();
        let test = async {
            match table_empty(LOCAL_TABLE).await {
                // Some test sandboxes forbid NETLINK_ROUTE outright.
                Err(error) if error.kind() == io::ErrorKind::PermissionDenied => return,
                result => assert!(!result.unwrap()),
            }
            assert!(table_empty(u32::MAX).await.unwrap());
            assert!(in_local_table(Ipv4Addr::LOCALHOST).await.unwrap());
            assert!(has_address(index, Ipv4Addr::LOCALHOST, 8).await.unwrap());
            assert!(!has_address(index, Ipv4Addr::LOCALHOST, 24).await.unwrap());
            assert!(!has_master(index, index).await.unwrap());
            assert!(!is_vrf(index, 30561).await.unwrap());
            assert!(LinkWatch::new().is_ok());
        };
        tokio::time::timeout(std::time::Duration::from_secs(2), test)
            .await
            .unwrap();
    }
}
