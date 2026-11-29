"""Read the B2 workflow artifact from standard input, without extracting files."""
import io
import stat
import sys
import zipfile

limit = 512 * 1024
data = sys.stdin.buffer.read(limit + 1)
if len(data) > limit:
    raise ValueError("archive too large")
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    entries = archive.infolist()
    if len(entries) != 1:
        raise ValueError("expected one report")
    entry = entries[0]
    if (entry.filename != "report.json" or entry.file_size > limit or
            entry.flag_bits & 1 or stat.S_ISLNK(entry.external_attr >> 16) or
            entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
        raise ValueError("invalid report")
    sys.stdout.buffer.write(archive.read(entry))
