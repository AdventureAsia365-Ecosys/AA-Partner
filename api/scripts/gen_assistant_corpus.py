#!/usr/bin/env python3
"""The help text the agency assistant answers from (AA-704, root ADR 0026 "The corpus").

    python3 scripts/gen_assistant_corpus.py <AA-Ecosys checkout>            # rewrite the corpus (from api/)
    python3 scripts/gen_assistant_corpus.py --check <AA-Ecosys checkout>    # exit 1 on drift
    python3 scripts/gen_assistant_corpus.py --screen                        # rule 3 on the committed file (CI "Lint")

Sources: the agency parts of two root guides (``docs/guides/{crm,content-studio}-runbook{,.vi}.md``), and this repo's
own in-app help (``web/lib/i18nHelp.ts``) and released What's new entries (``web/lib/whatsNew.ts``). Output:
``app/assistant/corpus.generated.json``, never edited by hand.

What an agency member may not read stays out by three rules, each of which stops the generator:

1. **Every heading is classified** (:data:`PAGES`, in page order, both languages). A heading that is new, renamed or
   moved is an error, so a guide edit cannot bring staff text in. A section marked ``learn-tier: staff`` may only be
   :func:`only`: the named rows and paragraphs, nothing else.
2. **A clause for staff inside an agency paragraph is cut by an exact replacement** that must match exactly once.
3. **The result is searched**: words of the staff side (:data:`FORBIDDEN`) and personal data (the F3 detectors of
   ``app/privacy/patterns.py``).

``scripts/check_vendored_copies.py`` (CI "Vendored CIS copies") rebuilds the corpus from AA-Ecosys ``master`` and fails
when it differs; ``tests/unit/test_aa704_corpus.py`` proves the rules and the in-repo half offline. Standard library
only (with ``app/privacy``, which is too).
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

API = Path(__file__).resolve().parents[1]
WEB_LIB = API.parent / "web" / "lib"
OUT = API / "app" / "assistant" / "corpus.generated.json"
if str(API) not in sys.path:
    sys.path.insert(0, str(API))

from app.privacy import patterns  # noqa: E402 — after the path line above (the script runs without an install)

MAX_CHUNK_CHARS = 1200
STAFF_MARK = "<!-- learn-tier: staff -->"
LANGS = ("en", "vi")

FORBIDDEN = (
    (r"https?://|lumiguides|/staff\b|\blocalhost\b", "an address"),
    (r"CIS admin|Agencies \(CRM\)|Platform › Settings|Plans & add-ons|platform-admin|\bconsole\b", "a staff page"),
    (r"engineer on duty|tech lead|kỹ sư trực|ground operations|điều hành mặt đất|break-glass", "a staff role"),
    (r"\bcrm\.[a-z_]+|\bcis\.[a-z_]+|`", "a setting key or code"),
    (r"\b(?:AA|PR|KAN|SUP)-\d+\b|\bJira\b|\brunbook\b|AA-Partner\b|\bDev\b|\bsynthetic\b", "an internal reference"),
)


class CorpusError(ValueError):
    """A source no longer fits the configuration; the message says what to classify or change."""


@dataclass(frozen=True)
class Section:
    en: str
    vi: str
    use: bool = False
    # None = the whole section; else the (en, vi) first words of the rows and paragraphs kept.
    keep: tuple[tuple[str, str], ...] | None = None
    # (language, old, new): exact text of the section with its line breaks folded to spaces.
    cut: tuple[tuple[str, str, str], ...] = ()
    # The (en, vi) words shown with a citation when the heading alone does not say what the section is about.
    title: tuple[str, str] | None = None


def out(en: str, vi: str) -> Section:
    return Section(en, vi)


def whole(en: str, vi: str, *cut: tuple[str, str, str], title: tuple[str, str] | None = None) -> Section:
    return Section(en, vi, use=True, cut=cut, title=title)


def only(en: str, vi: str, keep: tuple[tuple[str, str], ...], *cut: tuple[str, str, str]) -> Section:
    return Section(en, vi, use=True, keep=keep, cut=cut)


_CONTACT_EN = "tell your Adventure Asia contact"
_CONTACT_VI = "báo người phụ trách của bạn ở Adventure Asia"

CRM = (
    out("What changed (03/12/2026)", "Có gì thay đổi (03/12/2026)"),
    only(
        "1. Who uses it",
        "1. Ai dùng",
        (
            ("The CRM for agencies", "CRM cho đại lý"),
            ("| **Agency team**", "| **Đội ngũ đại lý**"),
            ("| **The agency's travellers**", "| **Khách du lịch của đại lý**"),
            ("The agency owns its clients' data", "Đại lý sở hữu dữ liệu khách hàng"),
        ),
        ("en", " Four groups use it:", ""),
        ("vi", " Bốn nhóm sử dụng:", ""),
    ),
    out("2. Addresses", "2. Địa chỉ"),
    out("3. Get an account", "3. Lấy tài khoản"),
    out("A new agency (Adventure Asia)", "Một đại lý mới (Adventure Asia)"),
    whole("Joining an agency (every member)", "Tham gia một đại lý (mọi thành viên)"),
    whole("The owner invites the team", "Owner mời đội ngũ"),
    out("Adventure Asia staff console", "Console nhân sự Adventure Asia"),
    out("4. Sign in and out", "4. Đăng nhập và đăng xuất"),
    whole(
        "Agency team",
        "Đội ngũ đại lý",
        ("en", "Open `https://portal.lumiguides.it.com` and choose", "Open AA Partner and choose"),
        ("vi", "Mở `https://portal.lumiguides.it.com` và chọn", "Mở AA Partner và chọn"),
        title=("Sign in and out (agency team)", "Đăng nhập và đăng xuất (đội ngũ đại lý)"),
    ),
    out("Adventure Asia staff", "Nhân sự Adventure Asia"),
    whole("Travellers", "Khách du lịch", title=("How travellers sign in", "Khách du lịch đăng nhập thế nào")),
    only(
        "5. Roles",
        "5. Vai trò",
        (("| **Owner**", "| **Owner**"), ("| **Agent**", "| **Agent**"), ("| **Assistant**", "| **Assistant**")),
    ),
    whole("6. The menu (agency app)", "6. Menu (ứng dụng đại lý)"),
    out("7. Day-to-day tasks", "7. Việc hằng ngày"),
    whole("First day (owner)", "Ngày đầu tiên (owner)"),
    whole("Receive inquiries", "Nhận yêu cầu"),
    whole("Work a trip from inquiry to booking", "Xử lý một chuyến đi từ yêu cầu tới đặt chỗ"),
    whole("AA items and AA's suppliers", "Mục AA và nhà cung cấp của AA"),
    whole(
        "AA prices (owner and agent)",
        "Giá AA (owner và agent)",
        ("en", " Its columns `includes`, `cis_inclusions` and `cis_exclusions` hold", " Three of its columns hold"),
        ("vi", " Các cột `includes`, `cis_inclusions` và `cis_exclusions` ghi", " Ba cột của file ghi"),
    ),
    whole("Clients", "Khách hàng"),
    whole("Money and follow-up", "Tiền và theo dõi"),
    whole("Allow Adventure Asia support (owner)", "Cho phép bộ phận hỗ trợ Adventure Asia (owner)"),
    whole("When the CRM plan ends", "Khi gói CRM kết thúc"),
    whole("Leave or delete data (owner)", "Rời đi hoặc xoá dữ liệu (owner)"),
    out("Adventure Asia staff", "Nhân sự Adventure Asia"),
    only(
        "8. When something looks wrong",
        "8. Khi có gì đó sai",
        (
            ("| A page says the CRM service did not answer", "| Một trang báo dịch vụ CRM không trả lời"),
            ('| "This agency is locked by AA"', '| "This agency is locked by AA"'),
            ("| Lost phone or authenticator app", "| Mất điện thoại hoặc ứng dụng xác thực"),
            ("| An invitation does not arrive", "| Lời mời không tới"),
            ('| An AA line still says "Waiting for supplier"', '| Một dòng AA vẫn hiện "Waiting for supplier"'),
            ('| "Supplier declined: ask AA', '| "Supplier declined: ask AA'),
            ("| A client cannot accept", "| Khách không chấp nhận được"),
            ('| "Possible double dinner"', '| "Possible double dinner"'),
            ('| AA prices: "AA cannot be reached', '| AA prices: "AA cannot be reached'),
            ("| The grace banner", "| Dải thông báo ân hạn"),
            ("Agencies contact their Adventure Asia contact.", "Đại lý liên hệ người phụ trách"),
        ),
        ("en", "Open the CRM health page; try again in a minute", f"Try again in a minute; if it stays, {_CONTACT_EN}"),
        ("vi", "Mở trang health của CRM; thử lại sau một phút", f"Thử lại sau một phút; nếu vẫn vậy, {_CONTACT_VI}"),
        ("en", "contacts Adventure Asia; an admin unlocks it on **Agencies (CRM)**", "contacts Adventure Asia"),
        ("vi", "liên hệ Adventure Asia; một admin mở khoá ở **Agencies (CRM)**", "liên hệ Adventure Asia"),
        ("en", " (member recovery runbook in AA-Partner)", ""),
        ("vi", " (runbook khôi phục thành viên trong AA-Partner)", ""),
        ("en", "if it stays, tell the engineer on duty", f"if it stays, {_CONTACT_EN}"),
        ("vi", "nếu vẫn vậy, báo kỹ sư trực", f"nếu vẫn vậy, {_CONTACT_VI}"),
        ("en", "; an admin can give that agency more grace days on **Platform › Settings**", ""),
        ("vi", "; một admin có thể cho đại lý đó thêm ngày ân hạn ở **Platform › Settings**", ""),
        (
            "en",
            " Inside Adventure Asia, the engineer on duty (during the dev phase, the tech lead) follows "
            "[incident response](../ops/incident-response.md); the CRM encryption keys runbook is "
            "[CRM keys](../ops/runbooks/crm-keys.md).",
            "",
        ),
        (
            "vi",
            " Bên trong Adventure Asia, kỹ sư trực (trong giai đoạn dev là tech lead) theo "
            "[ứng phó sự cố](../ops/incident-response.md); runbook khoá mã hoá của CRM là "
            "[CRM keys](../ops/runbooks/crm-keys.md).",
            "",
        ),
    ),
    out("9. Dev-phase caveats", "9. Lưu ý giai đoạn Dev"),
    out("Sources (for maintainers)", "Nguồn (cho người bảo trì)"),
)

STUDIO = (
    out("What changed (03/12/2026)", "Có gì mới (03/12/2026)"),
    whole(
        "1. Who uses it",
        "1. Ai dùng",
        (
            "en",
            " Its users are the members of a **tenant**. Adventure Asia staff set tenants up from the CIS admin; they "
            "do not work inside the studio.",
            "",
        ),
        (
            "vi",
            " Người dùng là thành viên của một **tenant**. Nhân sự Adventure Asia thiết lập tenant từ CIS admin; họ "
            "không làm việc bên trong studio.",
            "",
        ),
    ),
    out("2. Address", "2. Địa chỉ"),
    only(
        "3. Get an account",
        "3. Lấy tài khoản",
        (
            ("3. **The member opens the invitation", "3. **Thành viên mở e-mail mời**"),
            ("4. The page shows the sign-in address", "4. Trang hiện địa chỉ để đăng nhập"),
            ("5. Set up an **authenticator app**", "5. Cài một **ứng dụng xác thực**"),
            ("6. Choose **Accept invitation**", "6. Chọn **Accept invitation**"),
            ("If the address already has an AA Partner account", "Nếu địa chỉ đó đã có tài khoản AA Partner"),
        ),
        (
            "en",
            "(**Send invitation again…**; the old link stops working)",
            "from Adventure Asia (the old link stops working)",
        ),
        (
            "vi",
            "(**Send invitation again…**; đường link cũ hết dùng được)",
            "từ Adventure Asia (đường link cũ hết dùng được)",
        ),
    ),
    whole(
        "4. Sign in and out",
        "4. Đăng nhập và đăng xuất",
        ("en", "1. Open `https://portal.lumiguides.it.com/portal/dashboard`.", "1. Open the Content studio."),
        ("vi", "1. Mở `https://portal.lumiguides.it.com/portal/dashboard`.", "1. Mở Content studio."),
    ),
    whole(
        "5. Roles",
        "5. Vai trò",
        ("en", " (CIS admin › **Tenants** › **Members** tab)", ""),
        ("vi", " (CIS admin › **Tenants** › tab **Members**)", ""),
    ),
    whole("6. The menu", "6. Menu"),
    out("7. Day-to-day tasks", "7. Việc hằng ngày"),
    whole("Set up the brand once", "Thiết lập thương hiệu một lần"),
    whole("Pick and rewrite tours", "Chọn và viết lại tour"),
    whole("Approve tour text for your TripPlanner site", "Duyệt nội dung tour cho trang TripPlanner"),
    whole("Check AA prices", "Xem giá AA"),
    whole("Write and publish content", "Viết và đăng nội dung"),
    whole("Keep an eye on the account", "Theo dõi tài khoản"),
    only(
        "8. When something looks wrong",
        "8. Khi có gì đó sai",
        (
            ("| The page reloads", "| Trang tải lại"),
            ("| **Content studio unavailable**", "| **Content studio unavailable**"),
            ('| A card says "Could not load', '| Một thẻ báo "Could not load'),
            ("| A rewrite or a post fails", "| Viết lại hoặc viết bài bị lỗi"),
            ("| \"Your plan's AI writing allowance", "| \"Your plan's AI writing allowance"),
            ('| "This edit changes a tour fact"', '| "This edit changes a tour fact"'),
            ('| "Read this piece through', '| "Read this piece through'),
            ("| Publishing fails", "| Đăng bài bị lỗi"),
            ("| A rewritten tour is not on", "| Một tour đã viết lại không hiện"),
            ("| No **Show on my site** button", "| Không có nút **Show on my site**"),
            ("| Lost phone or authenticator app", "| Mất điện thoại hoặc ứng dụng xác thực"),
            ("Partner brands contact their Adventure Asia contact.", "Thương hiệu đối tác liên hệ người phụ trách"),
        ),
        ("en", "; the engineer on duty resets the second step", " to reset the second step"),
        ("vi", "Báo Adventure Asia; kỹ sư trực đặt lại bước thứ hai", "Báo Adventure Asia để đặt lại bước thứ hai"),
        (
            "en",
            " Inside Adventure Asia, the engineer on duty (during the dev phase, the tech lead) checks **Tenants** and "
            "**Content quality** in the CIS admin and the [incident response](../ops/incident-response.md) rules.",
            "",
        ),
        (
            "vi",
            " Bên trong Adventure Asia, kỹ sư trực (trong giai đoạn dev là tech lead) xem **Tenants** và **Content "
            "quality** trong CIS admin và theo quy tắc [ứng phó sự cố](../ops/incident-response.md).",
            "",
        ),
    ),
    out("9. Dev-phase caveats", "9. Lưu ý giai đoạn Dev"),
    out("Sources (for maintainers)", "Nguồn (cho người bảo trì)"),
)

# page stem under docs/guides/ -> (title shown with a citation, sections)
PAGES: dict[str, tuple[dict[str, str], tuple[Section, ...]]] = {
    "crm-runbook": ({"en": "CRM guide", "vi": "Hướng dẫn CRM"}, CRM),
    "content-studio-runbook": ({"en": "Content studio guide", "vi": "Hướng dẫn Content studio"}, STUDIO),
}

_HEADING = re.compile(r"^#{2,3} (.+)$")
_ITEM = re.compile(r"^(?:\d+\. |- )")


def root_path(stem: str, lang: str) -> str:
    return f"docs/guides/{stem}{'' if lang == 'en' else '.vi'}.md"


def split_sections(text: str) -> list[tuple[str, list[str]]]:
    """(heading, lines) of every ``##`` / ``###`` heading; what stands before the first one is dropped."""
    found: list[tuple[str, list[str]]] = []
    for line in text.splitlines():
        m = _HEADING.match(line)
        if m:
            found.append((m.group(1).strip(), []))
        elif line.startswith("#") and found:
            raise CorpusError(f"heading of another level: {line!r}")
        elif found:
            found[-1][1].append(line)
    return found


def blocks(lines: list[str]) -> list[str]:
    """Paragraphs, list items (with what is nested in them) and table rows, each folded to one line."""
    result: list[str] = []
    fresh = True
    for line in lines:
        if not line.strip() or line.strip() == STAFF_MARK:
            fresh = True
            continue
        if fresh or line.startswith("|") or _ITEM.match(line):
            result.append(line.strip())
        else:
            result[-1] += " " + line.strip()
        fresh = False
    return result


def section_blocks(where: str, section: Section, lang: str, lines: list[str]) -> list[str]:
    """The blocks of one section an agency member may read."""
    found = blocks(lines)
    for cut_lang, old, new in section.cut:
        if cut_lang != lang:
            continue
        if sum(b.count(old) for b in found) != 1:
            raise CorpusError(f"{where}: the staff clause {old!r} must be there exactly once; update the configuration")
        found = [b.replace(old, new) for b in found]
    if section.keep is not None:
        kept: list[str] = []
        for pair in section.keep:
            want = pair[LANGS.index(lang)]
            hits = [b for b in found if b.startswith(want)]
            if len(hits) != 1:
                raise CorpusError(f"{where}: {len(hits)} rows or paragraphs start with {want!r}, want 1")
            kept += hits
        found = kept
    # The header of a table names its columns only; a row reads on its own ("what: then what").
    is_rule = [bool(re.fullmatch(r"\|[-| :]+\|", b)) for b in found]
    return [b for i, b in enumerate(found) if not is_rule[i] and not (i + 1 < len(found) and is_rule[i + 1])]


def plain(block: str) -> str:
    """Markdown to the plain text a prompt holds: no emphasis, no link targets, table cells joined."""
    if block.startswith("|"):
        cells = [c.strip() for c in block.strip("|").split("|")]
        block = f"{cells[0]}: {', '.join(cells[1:])}"
    block = re.sub(r"<!--.*?--!?>", "", block, flags=re.DOTALL)
    if "<!--" in block:  # a comment is a note to authors: one that never closes must not reach a prompt
        raise CorpusError(f"an HTML comment that does not end: {block[:80]!r}")
    block = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", block)
    return re.sub(r"\s+", " ", block.replace("**", "")).strip()


def renumber(items: list[str]) -> list[str]:
    """Steps count from 1 again when the steps for staff before them were left out."""
    n = 0
    done = []
    for item in items:
        m = re.match(r"^\d+\. ", item)
        n = n + 1 if m else 0
        done.append(f"{n}. {item[m.end() :]}" if m else item)
    return done


def slug(heading: str) -> str:
    """The anchor GitHub gives a heading, so an id reads like the page's own link."""
    return re.sub(r"\s", "-", re.sub(r"[^\w\- ]", "", heading.lower()))


def pack(texts: list[str], limit: int = MAX_CHUNK_CHARS) -> list[str]:
    """Texts joined into chunks of at most ``limit`` characters; one longer than that is cut between sentences."""
    pieces: list[str] = []
    for text in texts:
        pieces += re.split(r"(?<=[.;:]) ", text) if len(text) > limit else [text]
    chunks: list[str] = []
    for piece in pieces:
        if len(piece) > limit:
            raise CorpusError(f"a sentence of {len(piece)} characters: {piece[:80]!r}")
        if chunks and len(chunks[-1]) + 1 + len(piece) <= limit:
            chunks[-1] += "\n" + piece
        else:
            chunks.append(piece)
    return chunks


def _chunks(path: str, anchor: str, lang: str, title: str, texts: list[str]) -> list[dict[str, str]]:
    parts = pack(texts)
    return [
        {"id": f"{path}#{anchor}" + (f"~{n}" if n > 1 else ""), "lang": lang, "title": title, "text": part}
        for n, part in enumerate(parts, 1)
    ]


def page_chunks(stem: str, lang: str, text: str) -> list[dict[str, str]]:
    path = root_path(stem, lang)
    titles, config = PAGES[stem]
    found = split_sections(text)
    names = [getattr(s, lang) for s in config]
    if [h for h, _ in found] != names:
        odd = next(
            (f"{h!r} (expected {n!r})" for (h, _), n in zip(found, names, strict=False) if h != n),
            f"{len(found)} headings (expected {len(names)})",
        )
        raise CorpusError(f"{path}: heading {odd} is not classified in PAGES: say who reads it")
    result: list[dict[str, str]] = []
    for (heading, lines), section in zip(found, config, strict=True):
        if not section.use:
            continue
        where = f"{path} › {heading}"
        if section.keep is None and any(line.strip() == STAFF_MARK for line in lines):
            raise CorpusError(f"{where}: marked for staff, so only named rows may be kept")
        texts = renumber([plain(b) for b in section_blocks(where, section, lang, lines)])
        if not texts:
            raise CorpusError(f"{where}: nothing is left; classify it as out")
        name = section.title[LANGS.index(lang)] if section.title else re.sub(r"^\d+\. ", "", heading)
        result += _chunks(path, slug(heading), lang, f"{titles[lang]}: {name}", texts)
    return result


_TS_STRING = r'"((?:[^"\\]|\\.)*)"'


def _unquote(raw: str) -> str:
    return json.loads(f'"{raw}"')


def help_chunks(source: str) -> list[dict[str, str]]:
    """The help topics (``help.u.*`` and "Your data") of ``web/lib/i18nHelp.ts``, both languages."""
    parts = source.split("export const helpVi", 1)
    if len(parts) != 2:
        raise CorpusError("web/lib/i18nHelp.ts: helpEn and helpVi are not where they were")
    result = []
    for lang, part in zip(LANGS, parts, strict=True):
        words = {k: _unquote(v) for k, v in re.findall(rf'"([\w.]+)":\s*{_TS_STRING}', part)}
        topics = [(k[:-2], k, f"{k[:-2]}.b") for k in words if re.fullmatch(r"help\.u\.\w+\.t", k)]
        if not topics:
            raise CorpusError("web/lib/i18nHelp.ts: no help topic found")
        topics.append(("help.data", "help.data.title", "help.data.body"))
        for key, title, body in topics:
            if title not in words or body not in words:
                raise CorpusError(f"web/lib/i18nHelp.ts: {key} has no text in {lang}")
            result += _chunks(f"web/help.{lang}", key.split(".")[-1], lang, words[title], [words[body]])
    return result


def news_chunks(source: str) -> list[dict[str, str]]:
    """The released What's new entries; one with ``preview`` is for some agencies only and stays out."""
    result = []
    entries = re.split(r"\n  \{\n", source.split("export const WHATS_NEW", 1)[-1])[1:]
    for entry in entries:
        entry = entry.split("\n  },", 1)[0]
        ident = re.search(rf"^    id: {_TS_STRING}", entry, re.M)
        texts = re.findall(rf"(en|vi): \{{\s*title: {_TS_STRING},\s*body:\s*{_TS_STRING}", entry)
        if not ident or [lang for lang, _, _ in texts] != list(LANGS):
            raise CorpusError(f"web/lib/whatsNew.ts: an entry could not be read: {entry[:60]!r}")
        if re.search(r"^    preview:", entry, re.M):
            continue
        for lang, title, body in texts:
            result += _chunks(f"web/whats-new.{lang}", ident.group(1), lang, _unquote(title), [_unquote(body)])
    if not result:
        raise CorpusError("web/lib/whatsNew.ts: no entry found")
    return result


def screen(chunks: list[dict[str, str]]) -> None:
    """The last check: no word of the staff side, no personal data, no id twice."""
    for chunk in chunks:
        text = f"{chunk['title']}\n{chunk['text']}"
        for pattern, what in FORBIDDEN:
            hit = re.search(pattern, text, re.I if what == "a staff page" else 0)
            if hit:
                raise CorpusError(f"{chunk['id']}: {what} ({hit.group(0)!r}) an agency member may not read")
        kinds = sorted({s.kind for s in patterns.find(text)})
        if kinds:
            raise CorpusError(f"{chunk['id']}: looks like personal data ({', '.join(kinds)})")
    ids = [c["id"] for c in chunks]
    if len(ids) != len(set(ids)):
        raise CorpusError(f"an id twice: {sorted({i for i in ids if ids.count(i) > 1})}")


def web_chunks(web_lib: Path = WEB_LIB) -> list[dict[str, str]]:
    return help_chunks((web_lib / "i18nHelp.ts").read_text(encoding="utf-8")) + news_chunks(
        (web_lib / "whatsNew.ts").read_text(encoding="utf-8")
    )


def build(read_root: Callable[[str], str], web_lib: Path = WEB_LIB) -> dict[str, Any]:
    """The whole corpus; ``read_root`` gives the text of a path of AA-Ecosys."""
    chunks: list[dict[str, str]] = []
    for stem in PAGES:
        for lang in LANGS:
            chunks += page_chunks(stem, lang, read_root(root_path(stem, lang)))
    chunks += web_chunks(web_lib)
    screen(chunks)
    return {"generated_by": "api/scripts/gen_assistant_corpus.py", "chunks": chunks}


def render(corpus: dict[str, Any]) -> str:
    return json.dumps(corpus, ensure_ascii=False, indent=1) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("root", type=Path, nargs="?", help="a checkout of AA-Ecosys")
    parser.add_argument("--screen", action="store_true", help="only search the committed corpus (no checkout needed)")
    parser.add_argument("--check", action="store_true", help="exit 1 when the committed corpus differs")
    args = parser.parse_args(argv)
    try:
        if args.screen:
            screen(json.loads(OUT.read_text(encoding="utf-8"))["chunks"])
            print("assistant corpus: no staff word, no personal data")
            return 0
        if args.root is None:
            parser.error("name a checkout of AA-Ecosys, or use --screen")
        text = render(build(lambda path: (args.root / path).read_text(encoding="utf-8")))
    except CorpusError as exc:
        print(f"assistant corpus: {exc}", file=sys.stderr)
        return 1
    if args.check:
        same = OUT.is_file() and OUT.read_text(encoding="utf-8") == text
        print("assistant corpus: up to date" if same else f"assistant corpus: {OUT} is not what the sources give")
        return 0 if same else 1
    OUT.write_text(text, encoding="utf-8")
    print(f"assistant corpus: {text.count(chr(10) + '   "id"')} chunks, {len(text.encode())} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
