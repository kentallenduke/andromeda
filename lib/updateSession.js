export const RUNNING_BUILD_PATH = '/org/gnome/Shell/Extensions/Andromeda/RunningBuild';
export const RUNNING_BUILD_INTERFACE = 'org.gnome.Shell.Extensions.Andromeda.RunningBuild';
export const RUNNING_BUILD_XML = `<node><interface name="${RUNNING_BUILD_INTERFACE}">
    <method name="GetRunningBuild">
        <arg type="s" direction="out" name="commit"/>
        <arg type="s" direction="out" name="version"/>
    </method>
</interface></node>`;
