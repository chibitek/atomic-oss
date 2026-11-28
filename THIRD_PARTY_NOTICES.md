# Third-party notices: clipboard history

Atomic's clipboard history (electron/clipboard-policy.mjs) adapts small parts of
the projects below. GPL, AGPL and non-commercial clipboard managers (CopyQ,
Ditto, CrossPaste, PasteBar) informed the design only; none of their code is used.

## ClipBoardLine (MIT)

Source: https://github.com/orkunisitmak/clipboardline, commit 00452ebe7e0a55f68d71ec06152cc623ca8ed46a
Adapted: windows/lib/clipboard-policy.cjs (private-format and Windows
clipboard-history flag checks). The sequence channel in
windows/lib/clipboard-sequence.cjs needs ClipBoardLine's native monitor and was
not ported; Atomic re-checks the copy before reading it instead.

Copyright (c) 2026 Alejandro Buján

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## Maccy (MIT)

Source: https://github.com/p0deje/Maccy, commit f0b571e32e4031d7b91ba811f50d0f33e8e5548b
Adapted: the ignored pasteboard types in Maccy/Clipboard.swift and its default
ignored-types list.

Copyright (c) 2025 Alex Rodionov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## EcoPaste (Apache License 2.0)

Source: https://github.com/EcoPasteHub/EcoPaste, commit 5139d30b0f4c1309356a9b308c05092f1038bc9b
Adapted: the secret-detection patterns in src-tauri/src/clipboard/secrets.rs,
translated from Rust to JavaScript and changed to reject the whole clip rather
than redact it. Licensed under the Apache License, Version 2.0
(https://www.apache.org/licenses/LICENSE-2.0); a copy ships with Atomic as
licenses/OpenMausBot-LICENSE.txt. EcoPaste publishes no NOTICE file.
