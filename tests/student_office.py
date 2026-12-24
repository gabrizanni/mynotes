#!/usr/bin/env python3
"""A stand-in for LibreOffice: it writes a one-page PDF, or does what $FAKE_AGENT/office says."""
import os
from pathlib import Path
import sys
import time

HOME = Path(os.environ['FAKE_AGENT'])


def main():
    mode = (HOME / 'office').read_text().strip() if (HOME / 'office').is_file() else ''
    if '--version' in sys.argv:
        print('LibreOffice 9.9.9')
        return 0
    if mode == 'crash':
        os.abort()
    if mode == 'hang':
        (HOME / 'checking').touch()
        deadline = time.monotonic() + 120  # A test run that is killed must not leave this behind for hours.
        while time.monotonic() < deadline and HOME.is_dir():
            time.sleep(.05)
    content = b'BT /F1 12 Tf 50 750 Td (Ordinary text) Tj ET'
    objects = [b'<< /Type /Catalog /Pages 2 0 R >>', b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
               b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
               b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
               b'<< /Length %d >>\nstream\n%s\nendstream' % (len(content), content)]
    data, offsets = b'%PDF-1.4\n', []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += b'%d 0 obj\n%s\nendobj\n' % (number, body)
    table = b''.join(b'%010d 00000 n \n' % offset for offset in offsets)
    data += b'xref\n0 6\n0000000000 65535 f \n%strailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF' % (table, len(data))
    (Path(sys.argv[sys.argv.index('--outdir') + 1]) / (Path(sys.argv[-1]).stem + '.pdf')).write_bytes(data)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
