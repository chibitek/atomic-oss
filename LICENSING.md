# Licensing

Atomic is open source under the [Apache License 2.0](LICENSE), the whole
repository, apart from bundled third-party components that keep their own
licenses (see [NOTICE](NOTICE)).

## Who owns what

- **Chibitek's work.** Code, docs and assets that Chibitek, Inc. wrote for
  Atomic are Copyright 2026 Chibitek, Inc., licensed under Apache 2.0.
- **Inherited OpenMausBot code.** Atomic is a modified version of
  [OpenMausBot](https://github.com/milind-soni/OpenMausBot) by Milind Soni and
  the OpenMausBot contributors. That code stays under their copyright and
  under Apache 2.0, and the upstream notice is kept, unchanged, in
  [NOTICE](NOTICE). Files inherited from OpenMausBot and changed by Chibitek
  are listed in [MODIFICATIONS.md](MODIFICATIONS.md), as section 4(b) of the
  license asks.
- **Third-party components.** Bundled third-party software keeps its own
  license. Notices, license texts, source locations and the SBOM are in
  [NOTICE](NOTICE), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and
  [`third_party/`](third_party/).

[LICENSE](LICENSE) is the unmodified Apache 2.0 text; do not edit it.

## No enterprise carve-out

Upstream OpenMausBot kept an `enterprise/` folder under a separate,
source-available license. Atomic does not include it: the folder was removed,
and nothing in this repository is under that license. The server can still
run without the optional enterprise adapter it was built to load
(`server/enterprise.ts`); in that case it reports `{"edition":"oss"}`.

## Contributions

Contribute under Apache 2.0 (section 5 of the license). Submit only code you
wrote or have the right to contribute, and name any third-party code and its
license in the pull request. There is no Contributor License Agreement in
effect.

The licensing files and a few core paths are covered by
[`CODEOWNERS`](.github/CODEOWNERS): a Chibitek maintainer reviews changes there.

## Trademarks

The ownership of the OpenMausBot and MausBot names and mascot is not
established here. Upstream's own LICENSING.md now names Supamaus Software
Private Limited (upstream commit 49d4c571, Oct 6, 2026); Legal is checking.
The OpenMausBot name appears in Atomic only to credit the origin of the code.
The Apache License does not grant trademark rights (section 6).
