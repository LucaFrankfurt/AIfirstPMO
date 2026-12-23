/**
 * An answer, appearing as it is written.
 *
 * The model's words come in lumps — a sentence, a pause, half a table — and an
 * answer that was not streamed comes in one. Either way the reader sees it
 * written at an even pace, a word at a time, a little behind what is there:
 * never faster than it can be followed with the eye when there is time, and
 * never keeping back for long what has already arrived.
 *
 * What it shows is cut by `soFar`, so nobody sees the markings.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { TypingDots } from '../../kernel/design-system/conversation';
import { soFar, wordEnd } from './so-far';

/** Characters a second where nothing is waiting: a brisk reader's pace. */
const PACE = 90;
/** How far behind it may be, in milliseconds: what is waiting is written in this time. */
const BEHIND_MS = 600;
/** The same for an answer that arrived whole, which has nothing to wait for but the reader. */
const WHOLE_MS = 1400;
/** Written to the end of what there is for this long: the dots say that there is more. */
const PAUSE_MS = 700;

export function Written({ text, done, onDone, children }: {
  text: string;
  /** This is all of it. */
  done: boolean;
  /** All of it is on the screen. */
  onDone: () => void;
  children: (shown: string) => ReactNode;
}) {
  const [shown, setShown] = useState('');
  const [paused, setPaused] = useState(false);
  const now = useRef({ text, done, onDone });
  now.current = { text, done, onDone };
  const pen = useRef({ at: 0, pace: PACE, length: 0, inPieces: !done });

  useEffect(() => {
    let frame = 0;
    let before = performance.now();
    let caughtUp = before;
    const write = (time: number) => {
      const { text: all, done: whole, onDone: finish } = now.current;
      const state = pen.current;
      // A window nobody was looking at gets no frames; it goes on, it does not jump.
      const passed = Math.min(100, time - before);
      before = time;
      if (all.length !== state.length) {
        state.length = all.length;
        state.pace = Math.max(PACE, ((all.length - state.at) / (state.inPieces ? BEHIND_MS : WHOLE_MS)) * 1000);
      }
      state.at = Math.min(all.length, state.at + (state.pace * passed) / 1000);
      const behind = state.at < all.length;
      if (behind) caughtUp = time;
      setPaused(!whole && !behind && time - caughtUp > PAUSE_MS);
      if (whole && !behind) {
        setShown(all);
        finish();
        return;
      }
      setShown(soFar(all.slice(0, wordEnd(all, Math.floor(state.at)))));
      frame = requestAnimationFrame(write);
    };
    frame = requestAnimationFrame(write);
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <>
      {children(shown)}
      {(paused || !shown) && <TypingDots />}
    </>
  );
}
