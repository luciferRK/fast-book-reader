import { useEffect, useMemo, useRef, useState } from "react";
import "./SpeedReader.scss";

type SpeedReaderProps = {
  /** Full chapter text (plain text). */
  text: string;

  /** Whether playback is allowed (component still renders when false). */
  enabled: boolean;

  /** Words per minute. */
  wpm: number;

  /** Adds extra delay after punctuation. */
  punctuationDelayEnabled: boolean;

  /** Initial position (word index). */
  initialWordIndex?: number;

  /** Called whenever the current word index changes (for persistence). */
  onWordIndexChange?: (wordIndex: number) => void;

  /**
   * Fired when chapter ends (last word has been shown and playback stops).
   * You can show your own prompt outside, but this component also has a built-in prompt UI.
   */
  onChapterEnd?: () => void;

  /**
   * If provided, enables "Next chapter?" UI and calls this when user confirms.
   * (Auto-start is NOT performed inside this component.)
   */
  onRequestNextChapter?: () => void;

  /** Optional: chapter label for UI */
  chapterTitle?: string;
};

type Token = {
  raw: string;
  clean: string;
  delayMultiplier: number;
};

function clampInt(n: number, min: number, max: number): number {
  const v = Math.floor(Number.isFinite(n) ? n : min);
  return Math.max(min, Math.min(max, v));
}

function tokenize(text: string, punctuationDelayEnabled: boolean): Token[] {
  const parts = text
    .replace(/\r\n/g, "\n")
    .split(/\s+/g)
    .map((t) => t.trim())
    .filter(Boolean);

  return parts.map((raw) => {
    const clean = raw;

    let delayMultiplier = 1;

    if (punctuationDelayEnabled) {
      const endsWith = (re: RegExp) => re.test(clean);

      if (endsWith(/[.!?…]+["')\]]*$/)) delayMultiplier = 3.2;
      else if (endsWith(/[;:]+["')\]]*$/)) delayMultiplier = 2.8;
      else if (endsWith(/,+["')\]]*$/)) delayMultiplier = 2.35;
      else if (endsWith(/—+$/) || endsWith(/-+$/)) delayMultiplier = 2.25;
    }

    return { raw, clean, delayMultiplier };
  });
}

function pivotIndexForWord(word: string): number {
  const len = word.length;
  if (len <= 1) return 0;
  if (len <= 5) return 1;
  if (len <= 9) return 2;
  if (len <= 13) return 3;
  return 4;
}

function splitWordForPivot(word: string): {
  left: string;
  pivot: string;
  right: string;
  pivotIndex: number;
} {
  if (!word) return { left: "", pivot: "", right: "", pivotIndex: 0 };

  const idx = Math.min(
    Math.max(0, pivotIndexForWord(word)),
    Math.max(0, word.length - 1),
  );
  return {
    left: word.slice(0, idx),
    pivot: word.slice(idx, idx + 1),
    right: word.slice(idx + 1),
    pivotIndex: idx,
  };
}

export default function SpeedReader(props: SpeedReaderProps) {
  const {
    text,
    enabled,
    wpm,
    punctuationDelayEnabled,
    initialWordIndex = 0,
    onWordIndexChange,
    onChapterEnd,
    onRequestNextChapter,
    chapterTitle,
  } = props;

  const tokens = useMemo(
    () => tokenize(text, punctuationDelayEnabled),
    [text, punctuationDelayEnabled],
  );

  const [isPlaying, setIsPlaying] = useState(false);
  const isPlayingRef = useRef(false);

  const [wordIndex, setWordIndex] = useState(() =>
    clampInt(initialWordIndex, 0, Math.max(0, tokens.length - 1)),
  );
  const wordIndexRef = useRef(0);

  const [showEndPrompt, setShowEndPrompt] = useState(false);
  const tickTimeoutRef = useRef<number | null>(null);
  const endHandledRef = useRef(false);

  // Keep refs in sync with state (so the timer loop doesn't need wordIndex in deps).
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    wordIndexRef.current = wordIndex;
  }, [wordIndex]);

  // Keep wordIndex in-range when tokens change.
  useEffect(() => {
    const next = clampInt(
      wordIndexRef.current,
      0,
      Math.max(0, tokens.length - 1),
    );
    if (next !== wordIndexRef.current) {
      wordIndexRef.current = next;
      setWordIndex(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokens.length]);

  // Sync external initialWordIndex changes ONLY when the chapter text changes.
  // (If the parent re-renders and passes the same initial index again, we must not
  // force-stop playback.)
  const lastTextRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastTextRef.current === text) return;
    lastTextRef.current = text;

    setIsPlaying(false);
    isPlayingRef.current = false;

    setShowEndPrompt(false);
    endHandledRef.current = false;

    const next = clampInt(initialWordIndex, 0, Math.max(0, tokens.length - 1));
    wordIndexRef.current = next;
    setWordIndex(next);
  }, [text, initialWordIndex, tokens.length]);

  // Persist position changes.
  useEffect(() => {
    onWordIndexChange?.(wordIndex);
  }, [wordIndex, onWordIndexChange]);

  // Pause if disabled.
  useEffect(() => {
    if (!enabled) {
      setIsPlaying(false);
      isPlayingRef.current = false;
    }
  }, [enabled]);

  const currentToken = useMemo(
    () => tokens[wordIndex] ?? null,
    [tokens, wordIndex],
  );

  const pad = useMemo(() => {
    let maxLeft = 0;
    let maxRight = 0;

    const scan = tokens.length > 5000 ? tokens.slice(0, 5000) : tokens;

    for (const t of scan) {
      const { left, right } = splitWordForPivot(t.clean);
      if (left.length > maxLeft) maxLeft = left.length;
      if (right.length > maxRight) maxRight = right.length;
    }

    return { maxLeft, maxRight };
  }, [tokens]);

  const baseDelayMs = useMemo(() => {
    const safeWpm = Math.max(50, Math.min(2000, wpm));
    return Math.round(60000 / safeWpm);
  }, [wpm]);

  // Self-scheduling timer loop that does NOT depend on `wordIndex` to keep playing.
  const scheduleNextTick = useMemo(() => {
    return () => {
      if (!enabled) return;
      if (!isPlayingRef.current) return;

      const len = tokens.length;
      if (len === 0) {
        setIsPlaying(false);
        isPlayingRef.current = false;
        return;
      }

      const idx = wordIndexRef.current;

      if (idx >= len - 1) {
        if (!endHandledRef.current) {
          endHandledRef.current = true;
          setIsPlaying(false);
          isPlayingRef.current = false;
          setShowEndPrompt(true);
          onChapterEnd?.();
        }
        return;
      }

      // mid-chapter
      endHandledRef.current = false;

      const multiplier = tokens[idx]?.delayMultiplier ?? 1;
      const delay = Math.max(10, Math.round(baseDelayMs * multiplier));

      if (tickTimeoutRef.current != null) {
        window.clearTimeout(tickTimeoutRef.current);
        tickTimeoutRef.current = null;
      }

      tickTimeoutRef.current = window.setTimeout(() => {
        if (!isPlayingRef.current) return;

        const nextIdx = Math.min(wordIndexRef.current + 1, len - 1);
        wordIndexRef.current = nextIdx;
        setWordIndex(nextIdx);

        scheduleNextTick();
      }, delay);
    };
    // Important: intentionally NOT depending on wordIndex.
  }, [enabled, tokens, baseDelayMs, onChapterEnd]);

  useEffect(() => {
    // Cleanup on unmount
    return () => {
      if (tickTimeoutRef.current != null) {
        window.clearTimeout(tickTimeoutRef.current);
        tickTimeoutRef.current = null;
      }
    };
  }, []);

  // When play state flips on, kick off the loop.
  useEffect(() => {
    if (!enabled) return;

    if (isPlaying) {
      setShowEndPrompt(false);
      endHandledRef.current = false;
      scheduleNextTick();
    } else {
      if (tickTimeoutRef.current != null) {
        window.clearTimeout(tickTimeoutRef.current);
        tickTimeoutRef.current = null;
      }
    }
  }, [enabled, isPlaying, scheduleNextTick]);

  // Keyboard controls: Space play/pause, arrows +/- word, R restart.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (!enabled) return;

      if (e.key === " ") {
        e.preventDefault();
        setIsPlaying((p) => !p);
        setShowEndPrompt(false);
        return;
      }

      if (e.key === "ArrowRight") {
        e.preventDefault();
        setShowEndPrompt(false);
        setIsPlaying(false);
        isPlayingRef.current = false;

        const next = clampInt(
          wordIndexRef.current + 1,
          0,
          Math.max(0, tokens.length - 1),
        );
        wordIndexRef.current = next;
        setWordIndex(next);
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        setShowEndPrompt(false);
        setIsPlaying(false);
        isPlayingRef.current = false;

        const next = clampInt(
          wordIndexRef.current - 1,
          0,
          Math.max(0, tokens.length - 1),
        );
        wordIndexRef.current = next;
        setWordIndex(next);
        return;
      }

      if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        setShowEndPrompt(false);
        setIsPlaying(false);
        isPlayingRef.current = false;

        wordIndexRef.current = 0;
        setWordIndex(0);
        return;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, tokens.length]);

  const display = useMemo(() => {
    const word = currentToken?.clean ?? "";
    const { left, pivot, right } = splitWordForPivot(word);

    const leftPad = pad.maxLeft - left.length;
    const rightPad = pad.maxRight - right.length;

    const nbsp = "\u00A0";
    const paddedLeft = `${nbsp.repeat(Math.max(0, leftPad))}${left}`;
    const paddedRight = `${right}${nbsp.repeat(Math.max(0, rightPad))}`;

    return { paddedLeft, pivot, paddedRight, raw: currentToken?.raw ?? "" };
  }, [currentToken?.clean, currentToken?.raw, pad.maxLeft, pad.maxRight]);

  const progress = tokens.length
    ? Math.round(((wordIndex + 1) / tokens.length) * 100)
    : 0;

  function restart() {
    setShowEndPrompt(false);
    setIsPlaying(false);
    isPlayingRef.current = false;

    endHandledRef.current = false;

    wordIndexRef.current = 0;
    setWordIndex(0);
  }

  function step(delta: number) {
    setShowEndPrompt(false);
    setIsPlaying(false);
    isPlayingRef.current = false;

    const next = clampInt(
      wordIndexRef.current + delta,
      0,
      Math.max(0, tokens.length - 1),
    );
    wordIndexRef.current = next;
    setWordIndex(next);
  }

  function togglePlay() {
    if (!enabled) return;
    if (tokens.length === 0) return;

    if (wordIndexRef.current >= tokens.length - 1) {
      restart();
      return;
    }

    setShowEndPrompt(false);
    setIsPlaying((p) => !p);
  }

  function onNextChapterChoice(yes: boolean) {
    setShowEndPrompt(false);
    if (yes) onRequestNextChapter?.();
  }

  return (
    <section className="sr">
      <header className="sr__header">
        <div className="sr__left">
          <div className="sr__titleRow">
            <div className="sr__title">Speed Reading</div>
            {chapterTitle ? (
              <div className="sr__chapterTitle">{chapterTitle}</div>
            ) : null}
          </div>
          <div className="sr__meta">
            <span className="sr__pill">
              {tokens.length.toLocaleString()} words
            </span>
            <span className="sr__pill">{Math.max(1, wpm)} WPM</span>
            <span className="sr__pill">
              {progress}% • {Math.min(wordIndex + 1, tokens.length)}/
              {tokens.length}
            </span>
          </div>
        </div>

        <div className="sr__controls">
          <button
            type="button"
            className="epub-btn"
            onClick={togglePlay}
            disabled={!enabled || tokens.length === 0}
          >
            {isPlaying ? "Pause" : "Play"}
          </button>
          <button
            type="button"
            className="epub-btn"
            onClick={() => step(-10)}
            disabled={!enabled || tokens.length === 0}
          >
            -10
          </button>
          <button
            type="button"
            className="epub-btn"
            onClick={() => step(-1)}
            disabled={!enabled || tokens.length === 0}
          >
            ←
          </button>
          <button
            type="button"
            className="epub-btn"
            onClick={() => step(1)}
            disabled={!enabled || tokens.length === 0}
          >
            →
          </button>
          <button
            type="button"
            className="epub-btn"
            onClick={() => step(10)}
            disabled={!enabled || tokens.length === 0}
          >
            +10
          </button>
          <button
            type="button"
            className="epub-btn"
            onClick={restart}
            disabled={!enabled || tokens.length === 0}
          >
            Restart
          </button>
        </div>
      </header>

      <div className="sr__stage" aria-live="polite" aria-atomic="true">
        <div className="sr__wordBox">
          <span className="sr__leftPart">{display.paddedLeft}</span>
          <span className="sr__pivot" aria-hidden="true">
            {display.pivot || "\u00A0"}
          </span>
          <span className="sr__rightPart">{display.paddedRight}</span>
        </div>

        <div className="sr__hint">
          <span className="sr__hintKey">Space</span> play/pause •{" "}
          <span className="sr__hintKey">←</span>/
          <span className="sr__hintKey">→</span> step •{" "}
          <span className="sr__hintKey">R</span> restart
        </div>
      </div>

      {showEndPrompt ? (
        <div className="sr__endPrompt" role="dialog" aria-modal="true">
          <div className="sr__endCard">
            <div className="sr__endTitle">Chapter finished</div>
            <div className="sr__endText">
              Would you like to move to the next chapter?
            </div>
            <div className="sr__endActions">
              <button
                type="button"
                className="epub-btn epub-btn-secondary"
                onClick={() => onNextChapterChoice(false)}
              >
                Stay
              </button>
              <button
                type="button"
                className="epub-btn epub-btn-primary"
                onClick={() => onNextChapterChoice(true)}
                disabled={!onRequestNextChapter}
                title={
                  !onRequestNextChapter
                    ? "Next chapter is not available."
                    : undefined
                }
              >
                Next chapter
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
