# 103 — PDF TEXT IN THE BROWSER, AND INTAKE SAYS WHAT IT COULD NOT READ (from 2026-11-30)

One small session, **F14** (`docs/sessions/briefs/po-f14-browser-pdf-text.md`),
on her two answers of 2026-11-19 and her go of 2026-11-30. The browser version
of WILSON reads the words in a PDF, in the rate card's PDF import and in
R.A.B.B.I.T.'s intake, as the desktop app does since F13. And intake names any
file it could not read and says why, then carries on with the others. In plain
words below: what changed, where to click on the beta, what you will see, and
the numbers before and after, with two pictures. On 2026-12-01, on her answer
"Do it now" to question 1, the browser's reader was also made sturdier against
huge or broken files: its own section below, with a third picture.

## What changed

- **The rate card's PDF import works in the browser.** It said "PDF import runs in the desktop app only. Export the
  rate card as CSV or XLSX and import that instead." for every PDF. It now reads the PDF's words and shows the rows it
  found, exactly as the desktop app does.
- **R.A.B.B.I.T.'s intake reads a PDF in the browser.** A script, brief or treatment dropped in as a PDF was treated
  as blank, without a word, so the AI was given nothing from it. Its words are read now and sent on like any other
  file's.
- **Intake tells you about any file it could not read**, in the browser and in the desktop app alike. The small
  status box at the bottom left names each such file and says why, in one sentence, and the breakdown carries on with
  the files it could read. Before, a file that could not be read was dropped in silence. This covers more than PDFs:
  a Word or PowerPoint file that will not open and a file with nothing in it are named too.
- **If none of the files could be read, intake says so and stops.** It used to say "Breakdown ready" with nothing in
  it. Now the box says "Breakdown failed" and the intake page says "Intake failed", each with the reason.

Nothing changes in how the desktop app reads a PDF. The same words come out in both: the two were checked against each
other on 21 test PDFs and gave the same text every time.

## Where to click on the beta, and what you will see

1. **A rate card from a PDF.** In a spreadsheet, make a small rate card (a role and a day rate on each line, such as
   "Producer 1250") and save it as a PDF. On the beta, open **Rate card**, and under **Import** choose **PDF** and
   pick that file. The preview shows its rows, ready to add. *Picture F14 1* (in
   `103_pdf_text_in_the_browser pictures`).
2. **A file that is not a PDF.** Copy any text file, rename the copy so it ends in `.pdf`, and import it the same
   way. The preview says "PDF text extraction failed: This file is not a PDF, or it is damaged."
3. **Intake naming a file it could not read.** In **R.A.B.B.I.T.**, open a project, go to **Intake**, and add two
   files: any real script or brief, and the renamed text file from step 2 (or a PDF locked with a password). Run
   intake. The box at the bottom left says "1 file could not be read", then the file's name and the reason, while the
   breakdown is built from the other file. *Picture F14 2* shows the box when the only file given could not be read.

The first PDF you read in a browser session takes a moment longer: the reader is fetched only then (about 2.6 MB,
once), so the rest of the app loads no slower than before.

## The sentences you may see

| When | What it says |
|---|---|
| The file is not a PDF, or is damaged or empty | This file is not a PDF, or it is damaged. |
| The PDF has a password | This PDF is locked with a password. Save a copy without the password and try again. |
| The PDF is a scan or only pictures (intake) | No words were found in this PDF. It may be a scan, or pictures only. |
| Any other file with nothing in it (intake) | This file has no words in it. |
| A Word file that will not open (intake) | This Word file could not be opened. It may be damaged, or not a .docx file. |
| A PowerPoint file that will not open (intake) | This PowerPoint file could not be opened. It may be damaged, or not a .pptx file. |
| The reader itself did not arrive (browser only) | The PDF reader could not be loaded. Check your connection, reload the page and try again. |
| A PDF the reader could not get through | This PDF could not be read. (In the desktop app: "This PDF could not be read (extract-pdf 500).") |
| The PDF is over 100 MB (browser only, from 2026-12-01) | This PDF is too large to read: the limit is 100 MB. |
| Reading it took more than 30 seconds (browser only, from 2026-12-01) | This PDF took more than 30 seconds to read, so it was stopped. It may be damaged, or very long. |
| Anything else that could not be read (intake) | This file could not be read. |

The first two are word for word what the desktop app has said since F13.

## Sturdier against huge or broken files (2026-12-01)

You answered question 1 below with "Do it now", so this was done the next day, in the same session. It changes only
the browser version; the desktop app reads PDFs as before.

- **A PDF over 100 MB is refused at once, and says so.** "This PDF is too large to read: the limit is 100 MB."
  Before, 200 MB of the wrong thing renamed to `.pdf` could use up the tab's memory and close it. *Picture F14 3.*
- **A PDF that takes more than 30 seconds to read is stopped, and says so.** "This PDF took more than 30 seconds to
  read, so it was stopped. It may be damaged, or very long." Before, a broken file could keep the page waiting with
  no end.
- **A file the reader refuses leaves nothing behind.** Forty refused files in a row used to leave about 650 MB held
  until the page was reloaded. Now the page is where it started.
- **If the reader fails to load once, the next try works.** Before, nothing worked again until the page was
  reloaded. (One case still needs a reload, and the sentence still says so: when the reader's own code could not be
  fetched at all.)

**To try on the beta.** Take any file over 100 MB (a video will do), rename a copy so it ends in `.pdf`, and import
it in **Rate card**, under **Import**, **PDF**. The preview says at once "PDF text extraction failed: This PDF is too
large to read: the limit is 100 MB." Then import a normal PDF straight after: it reads as before.

**Two things to know.**

- The 100 MB limit also refuses a real PDF over 100 MB (a deck full of pictures can be one). Question 2 below.
- The 30-second limit also stops a real PDF that is extremely long: in the tests one of 15,000 pages read in 28
  seconds and one of 16,000 pages was stopped (fewer on a slower or a busier computer). The desktop app has no such
  limit.

## One thing only the beta can show

The reader has a helper file that every web host must hand over as a script. Both of the servers a session can run
do; whether the beta's host does could not be read from its documentation, so the first PDF you import there is the
proof. If step 1 works, it does. If it says "The PDF reader could not be loaded…" even after you reload the page,
tell the controller: one line of the site's settings fixes it, and nothing else is affected.

**Checked on 2026-12-01, by the controller, on the beta itself:** the beta's host does hand that file over as a
script, and a test PDF read there. Nothing in the site's settings needs to change. The sturdier reader of the same
day starts the helper itself, from the same file; that version has not been on the beta yet, so the same check is
made again once it is, and your first import there shows it too.

## What stays as it was

- A scan, or a PDF that is only pictures, still has no words to read. The rate card says so as before, and intake
  now names it.
- In some PDFs written in Chinese, Japanese or Korean those words are not read (the numbers and any English are),
  in the browser exactly as in the desktop app.
- What is typed into a fillable PDF form is not read, and a PDF with one damaged page is not read at all. Both are the
  same in the desktop app.
- The desktop app has no limit said in words on how big a PDF may be or how long it may take: a PDF over about 37 MB
  fails there without saying that size is why (older, written down). The browser has its two limits since
  2026-12-01, above. An ordinary 2,000-page PDF reads in just over a second in the browser and the page stays usable
  throughout.

## Before and after

| | Before | After |
|---|---|---|
| The rate card's PDF import in the browser | "PDF import runs in the desktop app only…" | its rows, or one sentence saying why not |
| Intake given a PDF in the browser | read as blank, in silence | its words go to the AI |
| Intake given a file it cannot read (browser and desktop) | dropped in silence | named, with the reason, and the rest carries on |
| Intake given only files it cannot read | "Breakdown ready", with nothing in it | "Breakdown failed", with the reasons |
| The app's main script, desktop app | 4,277,618 bytes | 4,280,623 (3,005 more) |
| The app's main script, browser version | 4,277,364 bytes | 4,280,335 (2,971 more) |
| Fetched the first time a PDF is read in a browser, and never before | nothing | two files, 521,094 and 2,076,112 bytes (about half a megabyte in all once the host compresses them) |
| The tests, two full runs each | 563 files; 14,881 passed | 567 files; 14,934 passed (the 53 new checks among them) |
| Checks in a real browser on every push | none for PDFs | three, a few seconds in all |

**How it was checked.** The browser's reader and the desktop app's were given the same 120 test PDFs (plain ones,
locked ones, damaged ones, 2,000 pages, right-to-left text and more) and gave the same words for every one, in the
test browser and in Chrome, Edge and Firefox as installed on this PC. Two rounds of review (four reviewers) found nothing unsafe; the small
things they found in the new work are fixed, and the rest is written down for later (`docs/OUTSTANDING.md`, F14-01 to
F14-20). Three of those are older faults in intake that the reviews turned up and that are not part of this work:
a text file with accents in it reaches the AI with those letters garbled; cancelling a run and starting another
straight away can make the second one say "failed" when it has not; and pressing "Review breakdown" from another tab
lands on an empty first step.

**Before and after, 2026-12-01 (the sturdier reader).**

| | Before | After |
|---|---|---|
| A file over 100 MB, in the browser | read whole; 200 MB of the wrong thing closed the tab | refused at once, in one sentence |
| A read that never ends | waited for with no end | stopped after 30 seconds, in one sentence |
| Forty refused files in a row | about 650 MB held until a reload | nothing held (36 MB before them, 40 MB after) |
| The reader failed to load once | every later try failed until a reload | the next try works |
| The app's main script, desktop app | 4,280,623 bytes | 4,282,770 (2,147 more) |
| The app's main script, browser version | 4,280,335 bytes | 4,282,482 (2,147 more) |
| The two files fetched on the first PDF read | 521,094 and 2,076,112 bytes | the same two files, unchanged |
| The tests | 567 files; 14,934 checks | 567 files; 14,957 checks |
| Checks in a real browser on every push | three | five, ten to fifteen seconds in all |

**How it was checked, 2026-12-01.** The new reader was run against the built site in the test browser: huge files,
broken files, files that are not PDFs, a helper that fails to arrive, never answers or falls over, and a read
stopped half way, each time looking at what the page still held afterwards. The same 120 test PDFs as before gave
the same words as the desktop app, every one. Two more rounds of review (one reviewer each) found nothing unsafe.
The first found five small things and six notes, and those in the new work are fixed. One of them was real: a read
that ended because the helper itself failed could stay in memory, and now does not. The second checked those fixes
and found them sound; it also caught nine statements in the notes that were wrong or not proven (numbers taken on a
busy PC, or misread), and each is corrected. On this PC the full test run
was unreliable that day for a reason that is the PC's (another program was holding nearly all of its network
ports); every test passed, but not all in one run, so the run on GitHub is the one to trust.

## Questions for you

(Asked in F14's chat too. The recommended answer is first; until you answer, nothing changes.)

1. **Should the browser's PDF reader be made sturdier against a huge or broken file?** ANSWERED on 2026-12-01: "Do
   it now". Done: the section "Sturdier against huge or broken files" above.
2. **Is 100 MB the right limit for a PDF in the browser?** a) Keep 100 MB (recommended): under it, even the worst
   broken file that could be built was survived and its memory given back; and the desktop app cannot read a PDF
   over about 37 MB at all today. b) Raise it: a bigger real PDF would read, and a big damaged file could close the
   tab again (at 200 MB it did).
