type Props = { compact?: boolean; light?: boolean }
export default function PayrollLogo({ compact = false, light = false }: Props) {
  return <span className={`payroll-logo${compact ? ' compact' : ''}${light ? ' light' : ''}`} aria-label="Payroll">
    <svg viewBox="0 0 40 40" role="img" aria-hidden="true"><rect x="1" y="1" width="38" height="38" rx="11" fill="currentColor"/><path d="M12 29V11h9.2c5.1 0 8.1 2.6 8.1 7s-3 7-8.1 7h-3.7v4H12Zm5.5-8.7h3.4c1.9 0 2.9-.8 2.9-2.3s-1-2.3-2.9-2.3h-3.4v4.6Z" fill="#fff"/></svg>
    {!compact && <span>Payroll</span>}
  </span>
}
