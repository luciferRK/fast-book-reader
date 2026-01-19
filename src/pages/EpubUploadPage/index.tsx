import { useMemo, useState } from "react";
import "./EpubUploadPage.scss";
import { useNavigate } from "react-router-dom";
import { parseEpubFileToPlainTextBook } from "../../lib/epub";
import { useAppDispatch, useAppSelector } from "../../store/hooks";
import {
  clearBook,
  setBook,
  setError,
  setParsing,
} from "../../store/epubSlice";

export default function EpubUploadPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();

  const { book, status, error, selectedChapterId } = useAppSelector(
    (s) => s.epub,
  );

  const [localError, setLocalError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const hasBook = !!book;

  const sortedChapters = useMemo(() => {
    if (!book) return [];
    return [...book.chapters].sort((a, b) => a.index - b.index);
  }, [book]);

  async function onPickFile(file: File) {
    setLocalError(null);

    if (!file.name.toLowerCase().endsWith(".epub")) {
      const msg = "Please select a valid .epub file.";
      setLocalError(msg);
      dispatch(setError(msg));
      return;
    }

    dispatch(setParsing());

    try {
      const parsed = await parseEpubFileToPlainTextBook(file, {
        dropEmptyChapters: true,
        deriveTitlesFromContentHeadings: true,
      });

      if (!parsed.chapters.length) {
        throw new Error("No readable chapters were found in this EPUB.");
      }

      dispatch(
        setBook({
          book: parsed,
          selectChapterId: parsed.chapters[0]?.id ?? null,
        }),
      );

      // Redirect into reader view for the first chapter
      const first = parsed.chapters[0];
      if (first) navigate(`/reader/${encodeURIComponent(first.id)}`);
      else navigate("/reader");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to parse EPUB.";
      setLocalError(msg);
      dispatch(setError(msg));
    }
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    void onPickFile(f);

    // allow picking the same file again to re-trigger change
    e.target.value = "";
  }

  function onOpenChapter(chapterId: string) {
    navigate(`/reader/${encodeURIComponent(chapterId)}`);
  }

  function onContinueReading() {
    if (!book) return;
    const targetId = selectedChapterId ?? book.chapters[0]?.id;
    if (!targetId) return;
    navigate(`/reader/${encodeURIComponent(targetId)}`);
  }

  function onClear() {
    dispatch(clearBook());
    navigate("/upload");
  }

  return (
    <div className="epub-page">
      <div className="epub-container">
        <header className="epub-upload__header">
          <div>
            <h1 className="epub-h1">EPUB Upload</h1>
            <p className="epub-sub">
              Upload an <span className="epub-code">.epub</span>, parse it into
              chapters, and read as plain text. Your last uploaded book is
              restored on refresh.
            </p>
          </div>

          <div className="epub-upload__headerActions">
            {hasBook && (
              <>
                <button
                  type="button"
                  onClick={onContinueReading}
                  className="epub-btn epub-btn-primary"
                >
                  Continue reading
                </button>
                <button
                  type="button"
                  onClick={onClear}
                  className="epub-btn epub-btn-secondary"
                >
                  Clear book
                </button>
              </>
            )}
          </div>
        </header>

        <section
          className={[
            "epub-upload__dropzone",
            isDragging ? "epub-upload__dropzone--dragging" : "",
          ].join(" ")}
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);

            const f = e.dataTransfer.files?.[0];
            if (f) void onPickFile(f);
          }}
        >
          <div className="epub-upload__dropzoneInner">
            <div className="epub-upload__dropTitle">Drop your .epub here</div>
            <div className="epub-upload__dropSub">or</div>

            <label className="epub-upload__fileLabel">
              <input
                type="file"
                accept=".epub,application/epub+zip"
                onChange={onInputChange}
                className="epub-upload__fileInput"
              />
              Choose a file
            </label>

            <div className="epub-upload__statusRow">
              <strong>Status:</strong>
              <span className="epub-upload__statusValue">
                {status === "idle" && "Idle"}
                {status === "hydrating" && "Restoring…"}
                {status === "parsing" && "Parsing…"}
                {status === "ready" && "Ready"}
                {status === "error" && "Error"}
              </span>
            </div>

            {(localError || error) && (
              <div className="epub-error">
                {localError ?? error}
                <div className="epub-error__hint">
                  If the book is very large, saving it may exceed browser
                  storage limits.
                </div>
              </div>
            )}
          </div>
        </section>

        <section className="epub-upload__section">
          <h2 className="epub-h2">Current book</h2>

          {status === "hydrating" ? (
            <div className="epub-empty">Restoring your book from storage…</div>
          ) : !book ? (
            <div className="epub-empty">
              No book loaded yet. Upload an{" "}
              <span className="epub-code">.epub</span> to get started.
            </div>
          ) : (
            <div className="epub-card">
              <div className="epub-upload__bookMeta">
                <div>
                  <div className="epub-upload__bookTitle">
                    {book.title ?? book.filename}
                  </div>
                  <div className="epub-upload__bookByline">
                    {book.author ? (
                      <>
                        <span>by</span> <span>{book.author}</span>
                      </>
                    ) : (
                      <span>{book.filename}</span>
                    )}
                  </div>
                </div>

                <div className="epub-upload__badges">
                  <span className="epub-badge">
                    {book.chapters.length} chapters
                  </span>
                </div>
              </div>

              <div className="epub-upload__tocHeaderRow">
                <h3 className="epub-h3">Table of contents</h3>
                <div className="epub-upload__tocHint">
                  Click a chapter to open it in the reader route.
                </div>
              </div>

              <ul className="epub-upload__tocList">
                {sortedChapters.map((ch) => (
                  <li key={ch.id} className="epub-upload__tocItem">
                    <button
                      type="button"
                      onClick={() => onOpenChapter(ch.id)}
                      className={[
                        "epub-upload__tocButton",
                        ch.id === selectedChapterId
                          ? "epub-upload__tocButton--active"
                          : "",
                      ].join(" ")}
                      title={ch.href ? `Source: ${ch.href}` : undefined}
                    >
                      <span className="epub-upload__tocIndex">
                        {ch.index + 1}.
                      </span>
                      <span className="epub-upload__tocTitle">{ch.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
