"use client";

import { Component, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkMath from "remark-math";
import remarkGfm from "remark-gfm";
import rehypeKatex from "rehype-katex";
import styles from "./RichText.module.css";

export type RichTextProps = {
  content: string;
  /**
   * Compact, single-line contexts (a practice question, a misconception) --
   * paragraphs render inline rather than as block elements, so the result
   * can sit inside an existing <li> or <p> without an invalid block-in-
   * block nesting.
   */
  inline?: boolean;
  /** The surrounding background is dark (MessageBubble's user variant) -- inline code needs a lighter background to stay readable. */
  onDark?: boolean;
};

/** Collapses a Markdown paragraph into its children -- used only in inline mode. */
const INLINE_COMPONENTS: Components = {
  p: ({ children }) => <>{children}</>,
};

/**
 * A table needs its own horizontal scroll container -- a wide place-value
 * or comparison table must never force the whole page to scroll.
 */
const BLOCK_COMPONENTS: Components = {
  table: ({ children }) => (
    <div className={styles.tableScroll}>
      <table>{children}</table>
    </div>
  ),
};

type BoundaryState = { failed: boolean };

/**
 * Model output is never guaranteed to be syntactically valid Markdown/LaTeX
 * (the schema validates the text fields, not their markup). A malformed
 * KaTeX expression throws inside rehype-katex's render pass -- this falls
 * back to the original, un-rendered text instead of taking down the whole
 * message or card.
 */
class RichTextBoundary extends Component<{ fallback: string; children: ReactNode }, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <span>{this.props.fallback}</span>;
    return this.props.children;
  }
}

/**
 * Shared Markdown + math renderer for every surface that shows model-
 * generated text (MessageBubble, PracticeQuestionCard,
 * AssessmentFeedbackCard) -- one place for remark-gfm/remark-math/
 * rehype-katex, so a rendering fix or a new plugin doesn't mean touching
 * three files. No rehype-raw is used, so literal HTML in model output is
 * escaped as text, never executed -- there is nothing here for a
 * sanitizer to strip, because nothing here can become a DOM element the
 * model didn't author through Markdown itself.
 */
export function RichText({ content, inline = false, onDark = false }: RichTextProps) {
  const body = (
    <ReactMarkdown
      remarkPlugins={[remarkMath, remarkGfm]}
      rehypePlugins={[rehypeKatex]}
      components={inline ? INLINE_COMPONENTS : BLOCK_COMPONENTS}
    >
      {content}
    </ReactMarkdown>
  );

  const wrapperClass = (inline ? styles.inline : styles.block) + (onDark ? ` ${styles.onDark}` : "");

  return (
    <RichTextBoundary fallback={content}>
      {inline ? <span className={wrapperClass}>{body}</span> : <div className={wrapperClass}>{body}</div>}
    </RichTextBoundary>
  );
}
