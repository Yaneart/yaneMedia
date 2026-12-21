export function AdminHeart({ isAdmin }: { isAdmin?: boolean }) {
  if (isAdmin !== true) return null;

  return (
    <span
      role="img"
      aria-label="Администратор"
      data-hint="Администратор"
      className="ms-1 shrink-0 text-[0.75em]"
    >
      ❤️
    </span>
  );
}
