export const TIPS_PATH = '/org/gnome/Shell/Extensions/Andromeda/Tips';
export const TIPS_INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.Tips';
export const TIPS_XML = `<node><interface name="${TIPS_INTERFACE}">
    <method name="TryIt">
        <arg type="s" direction="in" name="action"/>
        <arg type="b" direction="out" name="opened"/>
    </method>
    <method name="OpenPrefs">
        <arg type="s" direction="in" name="page"/>
    </method>
</interface></node>`;
