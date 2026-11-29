use std::{fs, path::Path};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let (src, out) = (&args[1], &args[2]);
    let files = [
        "device_to_device_messages.proto",
        "offline_wire_formats.proto",
        "securegcm.proto",
        "securemessage.proto",
        "ukey.proto",
        "wire_format.proto",
    ];
    let fds = protox::compile(files, [src]).expect("compile");
    std::fs::create_dir_all(out).unwrap();
    prost_build::Config::new()
        // Keep the request metadata out of the inline storage of every BWU frame.
        .boxed(".location.nearby.connections.BandwidthUpgradeNegotiationFrame.UpgradePathInfo.upgrade_path_request")
        .out_dir(out)
        .compile_fds(fds)
        .expect("generate");
    for (package, source, license) in [
        (
            "location.nearby.connections",
            "offline_wire_formats.proto",
            "Apache-2.0",
        ),
        ("securegcm", "securegcm.proto", "Apache-2.0"),
        ("securemessage", "securemessage.proto", "Apache-2.0"),
        ("sharing.nearby", "wire_format.proto", "BSD-3-Clause"),
    ] {
        let proto = fs::read_to_string(Path::new(src).join(source)).expect("read proto header");
        let copyright = proto.lines().next().expect("copyright line");
        assert!(copyright.starts_with("// Copyright "));
        let path = Path::new(out).join(format!("{package}.rs"));
        let generated = fs::read_to_string(&path).expect("read generated bindings");
        let (header, body) = generated.split_once('\n').expect("generated header");
        fs::write(
            path,
            format!("{header}\n{copyright}\n// SPDX-License-Identifier: {license}\n\n{body}"),
        )
        .expect("add attribution to generated bindings");
    }
}
