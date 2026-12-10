import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

/** Change notes use markdown: bullet lists, inline code and links. */
export function ChangeDescription({ text }: { text: string }) {
  return (
    <div className="change-description comment-markdown">
      <Markdown remarkPlugins={[remarkGfm, remarkBreaks]}>{text}</Markdown>
    </div>
  );
}
