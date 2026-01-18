import { useEffect, useMemo, useRef } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { useAppDispatch, useAppSelector } from "../store/hooks";
import { setSelectedChapterId } from "../store/epubSlice";

export default function EpubReaderPage() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const { chapterId: chapterIdParam } = useParams<{ chapterId?: string }>();

  const activeChapterBtnRef = useRef<HTMLButtonElement | null>(null);

  const { book, selectedChapterId, status } = useAppSelector((s) => s.epub);

  const chapters = useMemo(() => {
    if (!book) return [];
    return [...book.chapters].sort((a, b) => a.index - b.index);
  }, [book]);

  const chapterId = useMemo(() => {
    // Route param is authoritative if present; otherwise fall back to Redux selection.
    return chapterIdParam
      ? decodeURIComponent(chapterIdParam)
      : selectedChapterId;
  }, [chapterIdParam, selectedChapterId]);

  const selectedIndex = useMemo(() => {
    if (!chapterId) return -1;
    return chapters.findIndex((c) => c.id === chapterId);
  }, [chapters, chapterId]);

  const selectedChapter = useMemo(() => {
    if (selectedIndex < 0) return null;
    return chapters[selectedIndex] ?? null;
  }, [chapters, selectedIndex]);

  const prevChapter = useMemo(() => {
    if (selectedIndex <= 0) return null;
    return chapters[selectedIndex - 1] ?? null;
  }, [chapters, selectedIndex]);

  const nextChapter = useMemo(() => {
    if (selectedIndex < 0) return null;
    return chapters[selectedIndex + 1] ?? null;
  }, [chapters, selectedIndex]);

  // If a chapter id is present, keep Redux in sync so "Continue reading" works.
  useEffect(() => {
    if (!chapterId) return;
    if (chapterId !== selectedChapterId) {
      dispatch(setSelectedChapterId(chapterId));
    }
  }, [chapterId, selectedChapterId, dispatch]);

  // Keep the active chapter visible in the sidebar when selection changes.
  useEffect(() => {
    if (!selectedChapter) return;

    // If the active button is within the scroll viewport already, this is a no-op.
    activeChapterBtnRef.current?.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior: "smooth",
    });
  }, [selectedChapter?.id]);

  // Hydration guard:
  // While IndexedDB is loading on refresh, avoid redirecting to /upload (flicker).
  if (status === "hydrating") {
    return (
      <div className="epub-page epub-reader">
        <main className="epub-reader__main">
          <div className="epub-empty">Restoring your book from storage…</div>
        </main>
      </div>
    );
  }

  // If there is no book loaded, send user to upload page.
  if (!book) {
    return <Navigate to="/upload" replace />;
  }

  // If route param is missing, redirect to last selected (or first chapter).
  if (!chapterIdParam) {
    const fallback = selectedChapterId ?? chapters[0]?.id ?? null;
    if (fallback) {
      return (
        <Navigate to={`/reader/${encodeURIComponent(fallback)}`} replace />
      );
    }
  }

  // If we have a chapterId but it doesn't exist (e.g., book changed), redirect to first.
  if (chapterId && selectedIndex === -1) {
    const first = chapters[0]?.id;
    if (first)
      return <Navigate to={`/reader/${encodeURIComponent(first)}`} replace />;
  }

  function onSelectChapter(nextId: string) {
    dispatch(setSelectedChapterId(nextId));
    navigate(`/reader/${encodeURIComponent(nextId)}`);
  }

  function onPrev() {
    if (!prevChapter) return;
    onSelectChapter(prevChapter.id);
  }

  function onNext() {
    if (!nextChapter) return;
    onSelectChapter(nextChapter.id);
  }

  return (
    <div className="epub-page epub-reader">
      <header className="epub-reader__header">
        <div className="epub-reader__headerLeft">
          <div className="epub-reader__topRow">
            <Link to="/upload" className="epub-reader__backLink">
              ← Library
            </Link>
            <span className="epub-reader__dot">•</span>
            <span className="epub-reader__filename" title={book.filename}>
              {book.title ?? book.filename}
            </span>
          </div>

          <div className="epub-reader__metaRow">
            <span className="epub-badge">{book.chapters.length} chapters</span>
            {book.author ? (
              <span className="epub-badge">by {book.author}</span>
            ) : null}
          </div>
        </div>

        <div className="epub-reader__headerRight">
          <div className="epub-reader__navButtons">
            <button
              type="button"
              onClick={onPrev}
              disabled={!prevChapter}
              className="epub-btn"
              title={prevChapter ? prevChapter.title : "No previous chapter"}
            >
              Prev
            </button>
            <button
              type="button"
              onClick={onNext}
              disabled={!nextChapter}
              className="epub-btn"
              title={nextChapter ? nextChapter.title : "No next chapter"}
            >
              Next
            </button>
          </div>
        </div>
      </header>

      <div className="epub-reader__layout">
        <aside className="epub-reader__sidebar" aria-label="Chapters">
          <div className="epub-reader__sidebarTitle">Chapters</div>
          <ul className="epub-reader__chapterList">
            {chapters.map((c) => {
              const active = c.id === (selectedChapter?.id ?? "");
              return (
                <li key={c.id} className="epub-reader__chapterItem">
                  <button
                    type="button"
                    onClick={() => onSelectChapter(c.id)}
                    className={[
                      "epub-reader__chapterBtn",
                      active ? "epub-reader__chapterBtn--active" : "",
                    ].join(" ")}
                    title={c.title}
                    ref={active ? activeChapterBtnRef : null}
                  >
                    <span className="epub-reader__chapterIndex">
                      {c.index + 1}.
                    </span>
                    <span className="epub-reader__chapterName">{c.title}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        <main className="epub-reader__main epub-reader__main--withSidebar">
          {!selectedChapter ? (
            <div className="epub-empty">
              Couldn’t find that chapter. Try selecting another from the chapter
              list.
            </div>
          ) : (
            <>
              <div className="epub-reader__chapterHeader">
                <h1 className="epub-reader__chapterTitle">
                  {selectedChapter.index + 1}. {selectedChapter.title}
                </h1>
                <div className="epub-reader__chapterSub">
                  <span className="epub-reader__subtle">
                    {selectedChapter.text.length.toLocaleString()} characters
                  </span>
                  {selectedChapter.href ? (
                    <>
                      <span className="epub-reader__dot">•</span>
                      <span
                        className="epub-reader__subtle"
                        title={selectedChapter.href}
                      >
                        {selectedChapter.href}
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              <article className="epub-reader__article">
                <pre className="epub-reader__pre">{selectedChapter.text}</pre>
              </article>

              <footer className="epub-reader__footerNav">
                <div className="epub-reader__footerSide">
                  {prevChapter ? (
                    <button
                      type="button"
                      onClick={onPrev}
                      className="epub-reader__footerBtn"
                    >
                      ← {prevChapter.title}
                    </button>
                  ) : (
                    <span />
                  )}
                </div>

                <div className="epub-reader__footerSideRight">
                  {nextChapter ? (
                    <button
                      type="button"
                      onClick={onNext}
                      className="epub-reader__footerBtn"
                    >
                      {nextChapter.title} →
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
