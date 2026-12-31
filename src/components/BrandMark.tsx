export default function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="brand-mark">
      <span className="brand-mark-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" className="brand-mark-wave">
          <path d="M4 12.5v-1" />
          <path d="M8 15V9" />
          <path d="M12 17V7" />
          <path d="M16 15V9" />
          <path d="M20 12.5v-1" />
        </svg>
      </span>
      {!compact && <span className="brand-mark-name">MyAdvisor</span>}
    </span>
  );
}
