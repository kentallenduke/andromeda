"""Keep the polkit executable annotation aligned with Meson's libexecdir."""

from pathlib import Path
import sys
from xml.sax.saxutils import escape

source, destination, helper = sys.argv[1:]
policy = Path(source).read_text(encoding='utf-8')
executable = str(Path(helper).parent / 'andromeda/andromeda-admin')
policy = policy.replace('>/usr/libexec/andromeda/andromeda-admin</annotate>', f'>{escape(executable)}</annotate>')
policy = policy.replace('>/usr/libexec/andromeda-admin</annotate>', f'>{escape(helper)}</annotate>')
Path(destination).write_text(policy, encoding='utf-8')
