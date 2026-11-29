// Keep external devices and non-speaker ports under their original names.
export function audioDeviceName(name, streamName, port) {
    if (!/^alsa_(output|input)\.(pci|platform)-/.test(streamName ?? ''))
        return name;
    if (streamName.startsWith('alsa_output.') && /speaker/i.test(port ?? ''))
        return 'System Speakers';
    if (streamName.startsWith('alsa_input.') &&
        /^\[In\] (Mic\d?|DMIC\d?)$|internal-mic/i.test(port ?? '') &&
        !/head(set|phone)/i.test(port ?? ''))
        return 'System Microphone';
    return name;
}

// Gvc asserts (a CRITICAL each time) when asked for the active port of a stream
// that has none, such as a Bluetooth or virtual sink.
export function streamPort(stream) {
    return stream?.get_ports().length ? stream.get_port()?.port : undefined;
}

// Both Sound details and the desktop mixer show only application playback.
export function appVolumeStream(stream) {
    return !stream.is_event_stream && !stream.is_virtual &&
        !['org.gnome.Shell', 'org.gnome.Shell.Extensions', 'gnome-shell'].includes(stream.get_application_id());
}
