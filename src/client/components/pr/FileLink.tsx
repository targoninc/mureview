interface FileLinkProps {
  path: string;
  /** Full path shown in the tooltip, with its repository and layer. */
  title?: string;
  /** Whether this file is currently in view in the diff. */
  inView?: boolean;
  onOpen: () => void;
}

/** A changed file, drawn the same way in every list that links to it. */
export function FileLink({ path, title, inView = false, onOpen }: FileLinkProps) {
  return (
    <button
      type="button"
      className={`change-file-link${inView ? ' visible' : ''}`}
      aria-current={inView ? 'true' : undefined}
      title={title ?? path}
      onClick={onOpen}
    >
      {path}
    </button>
  );
}
