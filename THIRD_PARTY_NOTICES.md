# Third-Party Software Notices and Licenses

MyNotes incorporates or interacts with the following open-source software libraries:

## 1. pypdfium2 (PDFium)
- **License:** Apache License 2.0 / BSD 3-Clause
- **Description:** Python bindings to PDFium, the open-source PDF rendering engine developed by Google and the Chromium project.
- **Project URL:** https://github.com/pypdfium2-team/pypdfium2

## 2. PyAV (FFmpeg)
- **License:** BSD 3-Clause (PyAV wrapper), with FFmpeg's shared libraries inside: LGPL-2.1-or-later in the Windows
  installer, as below. The wheels on PyPI also have x264 and x265, which are GPL-2.0-or-later.
- **Description:** Pythonic bindings for the FFmpeg multimedia framework, used to read and convert audio.
- **Project URL:** https://github.com/PyAV-Org/PyAV, https://github.com/PyAV-Org/pyav-ffmpeg and https://ffmpeg.org
- **In the Windows installer:** PyAV 16.1.0 and FFmpeg 8.0.4, both unmodified, compiled by
  [`windows/setup/build_pyav.py`](https://github.com/gabrizanni/mynotes/blob/main/windows/setup/build_pyav.py) without
  FFmpeg's GPL and non-free parts and without any other library: no x264, x265, LAME or libiconv. FFmpeg's seven
  libraries (`avcodec`, `avdevice`, `avfilter`, `avformat`, `avutil`, `swresample`, `swscale`) are separate DLLs in
  `runtime/Lib/site-packages/av.libs`: you can replace them with your own build of the same version. The text of the
  license is in [`licenses/LGPL-2.1.txt`](licenses/LGPL-2.1.txt). The corresponding source, with the recipe that
  compiles it, is in the same release as the installer, as `MyNotes-third-party-sources-ffmpeg-8.0.4.tar`.
  FFmpeg is based in part on the work of the Independent JPEG Group: its `jfdctfst.c`, `jfdctint_template.c` and
  `jrevdct.c` come from libjpeg, changed by FFmpeg as that source shows.
- **Installers up to 0.5.5** carried the wheel from PyPI, and with x264 and x265 they were distributed as a whole under
  GPL-3.0-or-later. Their source is `MyNotes-third-party-sources-av-16.1.0.tar`, in the same release.
- **Mac and Linux packages** do not carry PyAV: setup downloads it from PyPI onto your computer.

## 3. Pillow
- **License:** HPND License (Historical Permission Notice and Disclaimer) / PIL Software License
- **Description:** The friendly PIL fork for Python image processing.
- **Project URL:** https://github.com/python-pillow/Pillow

## 4. python-docx
- **License:** MIT License
- **Description:** Python library for reading and writing Microsoft Word (.docx) files.
- **Project URL:** https://github.com/python-openxml/python-docx

## 5. python-pptx
- **License:** MIT License
- **Description:** Python library for creating and updating PowerPoint (.pptx) presentations.
- **Project URL:** https://github.com/scanny/python-pptx

## 6. lxml
- **License:** BSD 3-Clause, with libxml2, libxslt and zlib (MIT and zlib licenses) and GNU libiconv 1.17
  (LGPL-2.1-or-later) linked inside its wheel for Windows.
- **Description:** Reads and writes the XML inside Word and PowerPoint files, for python-docx and python-pptx.
- **Project URL:** https://github.com/lxml/lxml
- **In the Windows installer:** lxml 6.1.3 as published on PyPI. The text of libiconv's license is in
  [`licenses/LGPL-2.1.txt`](licenses/LGPL-2.1.txt). The source of libiconv and of what is linked with it, to compile the
  module again with another libiconv, is in `MyNotes-third-party-sources-ffmpeg-8.0.4.tar` too.

## Calendar runtime

- icalendar 7.3.0: BSD-2-Clause; https://github.com/collective/icalendar
- recurring-ical-events 3.8.2: LGPL-3.0-or-later, unmodified dynamically imported
  Python library. Source for this exact release:
  https://github.com/niccokunzmann/python-recurring-ical-events/archive/10792b9039e5ec1ba01ff3098af3beb705c1e649.zip
- x-wr-timezone 2.0.1: LGPL-3.0-or-later, unmodified dynamically imported Python
  library; https://github.com/niccokunzmann/x-wr-timezone

Dependency distributions retain their license files in the installed environment.
The user can replace or modify these Python libraries; they are not compiled into
the native recorder. MyNotes does not alter their license terms. LGPL-3.0 is written as additions to GPL-3.0: only for
this are both texts in [`licenses/`](licenses/).

## Setup and local transcription runtime

- uv: MIT OR Apache-2.0. The packaged executable is unmodified; upstream notices
  must accompany it. [Source and licenses](https://github.com/astral-sh/uv).
- CPython: Python Software Foundation license and included component licenses.
  Managed distributions retain their license files. [CPython license](https://docs.python.org/3/license.html).
- Argmax OSS Swift / WhisperKit: MIT. The packaging machine builds a pinned
  upstream checkout, retaining its license and dependency notices beside the
  bundled command-line executable/resources. [Source and license](https://github.com/argmaxinc/argmax-oss-swift).
- Speech model files are downloaded from the configured pinned model repository;
  the setup retains its model metadata and manifest. The release must retain the
  original model/tokenizer notices as well as those for the executable.
  [WhisperKit models](https://huggingface.co/argmaxinc/whisperkit-coreml) and
  [OpenAI Whisper model](https://huggingface.co/openai/whisper-large-v3).
- LibreOffice: Mozilla Public License 2.0, with additional bundled component
  licenses. Setup downloads an unmodified official distribution and retains its
  built-in license information. [Licenses](https://www.libreoffice.org/licenses/)
  and [source downloads](https://www.libreoffice.org/download/download-libreoffice/).
  The Windows installer does not carry it (up to 0.5.5 it did). On a PC without a
  LibreOffice that works, MyNotes downloads the official x64 package of LibreOffice
  26.8.3 from The Document Foundation, checks its SHA-256 and unpacks it, unmodified,
  in the user's own folder; menu translations, dictionaries and guides are left out.
  The Microsoft Visual C++ runtime inside that package goes beside the program.
  The source is in the [LibreOffice source archive](https://download.documentfoundation.org/libreoffice/src/26.8.3/).
- Windows transcription uses [whisper.cpp b5454](https://github.com/ggml-org/whisper.cpp/releases/tag/b5454).
  The bundled CLI and CPU libraries retain the upstream MIT license. The optional
  [Whisper large-v3-turbo weights](https://huggingface.co/openai/whisper-large-v3-turbo)
  are distributed under MIT and downloaded separately in GGML format.
- The Windows installer carries four files of the Microsoft Visual C++ runtime, beside the programs
  that need them: `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll` and `vcomp140.dll`.
  Copyright Microsoft Corporation. They are not under the MIT license of MyNotes: they are unmodified,
  signed by Microsoft, and come from the redistributable files of Visual Studio, which
  [Microsoft lets a program carry](https://learn.microsoft.com/visualstudio/releases/2026/redistribution)
  under its [license terms](https://visualstudio.microsoft.com/license-terms/). You may use them only
  with MyNotes, and may not modify, reverse engineer or distribute them on their own.
- Windows diarization uses [sherpa-onnx 2.0.3](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.3)
  and its ONNX Runtime dependency. The installed wheel retains their license
  files. The bundled models retain the [Pyannote segmentation MIT license](https://huggingface.co/pyannote/segmentation-3.0)
  and the [3D-Speaker Apache 2.0 license](https://github.com/alibaba-damo-academy/3D-Speaker/blob/main/LICENSE).
- The Linux payload (`setup/components.linux.lock.json`) carries `whisper-cli`, built
  from the same whisper.cpp tag at its pinned commit, with the upstream MIT license in
  `third-party/whisper.cpp/`. The program also contains
  [miniaudio](https://github.com/mackron/miniaudio) (public domain or MIT-0) and
  [stb_vorbis](https://github.com/nothings/stb) (public domain or MIT). It also carries uv
  0.12.9, with both of its licenses in `third-party/uv/`, and whisper.cpp's speech sample
  `samples/jfk.wav`, a short excerpt of President Kennedy's 1961 inaugural address. The
  Kennedy Library lists [its recording](https://www.jfklibrary.org/asset-viewer/archives/jfkwha-001)
  as public domain; upstream does not say which copy the sample comes from.
- Linux setup downloads the large-v3-turbo weights from the pinned
  [whisper.cpp model repository](https://huggingface.co/ggerganov/whisper.cpp), which
  declares MIT. LibreOffice comes from the user's own distribution, not from MyNotes.

## The app (`desktop/`)

- Fonts under the SIL Open Font License 1.1, reduced to the characters and weights in use;
  `desktop/src/assets/fonts/` holds each license and how the files were made:
  [EB Garamond](https://github.com/octaviopardo/EBGaramond12), Copyright 2017 The EB Garamond Project Authors;
  [Figtree](https://github.com/erikdkennedy/figtree), Copyright 2022 The Figtree Project Authors;
  [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono), Copyright 2020 The JetBrains Mono Project Authors.
- npm packages in the interface and Rust crates in the program: the source repository's
  [desktop/THIRD_PARTY.md](desktop/THIRD_PARTY.md), generated from the lock files with the
  license each package declares. Most are MIT or Apache-2.0. cssparser, dtoa-short,
  option-ext and selectors are MPL-2.0, unmodified, with sources on crates.io.
- The AppImage also copies system libraries, such as WebKitGTK, GTK and GStreamer (mostly LGPL),
  unmodified, from the Ubuntu system that builds it. The copyright and license file of each package is
  inside the AppImage, under `usr/share/doc/`; their source is in
  [Ubuntu's archive](https://packages.ubuntu.com) (`apt-get source <package>`).

Provider CLIs are external installations managed by their publishers. They are
not bundled into MyNotes, and their terms are separate from the MyNotes MIT
license. The release manifest records bundled file hashes; download manifests
record the exact selected runtime versions and integrity inputs.
