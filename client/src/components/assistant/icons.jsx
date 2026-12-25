const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' };

const icon = (children, size = 18) => function Icon() {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" {...line}>{children}</svg>;
};

/** The assistant's sign: a guiding star, with the gold dot of the Right Way logo. */
export function AssistantMark({ size = 20 }) {
  return (
    <svg className="assistant-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path className="assistant-mark-star" d="M11 2.5c.9 5.3 3.2 7.6 8.5 8.5-5.3.9-7.6 3.2-8.5 8.5-.9-5.3-3.2-7.6-8.5-8.5 5.3-.9 7.6-3.2 8.5-8.5z" fill="currentColor" />
      <circle cx="19" cy="19" r="2.4" fill="#F59E0B" />
    </svg>
  );
}

export const IconSend = icon(<path d="M12 19V5M6 11l6-6 6 6" strokeWidth="2.2" />, 20);
export const IconStop = icon(<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />, 20);
export const IconNew = icon(<><path d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6" /><path d="M17.6 3.9a1.8 1.8 0 0 1 2.5 2.5L12.5 14l-3.3.8.8-3.3z" /></>);
export const IconPanel = icon(<><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><path d="M9.5 4.5v15" /></>);
export const IconSearch = icon(<><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></>, 16);
export const IconSettings = icon(<><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><circle cx="15" cy="7" r="2" /><circle cx="9" cy="17" r="2" /></>);
export const IconCopy = icon(<><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" /></>, 16);
export const IconCheck = icon(<path d="m5 12.5 4.5 4.5L19 7.5" />, 16);
export const IconRetry = icon(<><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L19.5 9" /><path d="M19.5 4.5V9H15" /></>, 16);
export const IconEdit = icon(<path d="M16.5 4.6a2 2 0 0 1 2.9 2.9L8.5 18.4 4.5 19.5l1.1-4z" />, 16);
export const IconDelete = icon(<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10 10.5v5.5M14 10.5v5.5" />, 16);
export const IconDown = icon(<path d="M12 5v14M6 13l6 6 6-6" strokeWidth="2" />, 18);
export const IconChevron = icon(<path d="m9 6 6 6-6 6" />, 14);
export const IconDeep = icon(<><path d="M9.5 18h5M10.5 21h3" /><path d="M8.6 14.5A6 6 0 1 1 15.4 14.5c-.6.5-.9 1.1-.9 1.8H9.5c0-.7-.3-1.3-.9-1.8z" /></>, 16);
export const IconClose = icon(<path d="M6 6l12 12M18 6 6 18" strokeWidth="2" />, 16);
export const IconWarning = icon(<><path d="M12 4 2.8 19.5h18.4z" /><path d="M12 10v4.5M12 17v.2" /></>, 16);
