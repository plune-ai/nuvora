/* @ds-bundle: {"format":4,"namespace":"NuvoraDesignSystem_b6ffad","components":[{"name":"Avatar","sourcePath":"components/core/Avatar.jsx"},{"name":"Badge","sourcePath":"components/core/Badge.jsx"},{"name":"Button","sourcePath":"components/core/Button.jsx"},{"name":"Card","sourcePath":"components/core/Card.jsx"},{"name":"IconButton","sourcePath":"components/core/IconButton.jsx"},{"name":"Checkbox","sourcePath":"components/forms/Checkbox.jsx"},{"name":"Input","sourcePath":"components/forms/Input.jsx"},{"name":"Switch","sourcePath":"components/forms/Switch.jsx"},{"name":"AIReplyCard","sourcePath":"components/mail/AIReplyCard.jsx"},{"name":"Callout","sourcePath":"components/mail/Callout.jsx"},{"name":"MailListItem","sourcePath":"components/mail/MailListItem.jsx"},{"name":"SidebarNavItem","sourcePath":"components/navigation/SidebarNavItem.jsx"},{"name":"SmartLaneTile","sourcePath":"components/navigation/SmartLaneTile.jsx"},{"name":"AttachmentChip","sourcePath":"components/productivity/AttachmentChip.jsx"},{"name":"CalendarEventItem","sourcePath":"components/productivity/CalendarEventItem.jsx"},{"name":"TaskItem","sourcePath":"components/productivity/TaskItem.jsx"}],"sourceHashes":{"components/core/Avatar.jsx":"ba195abe1942","components/core/Badge.jsx":"eb3c5877a260","components/core/Button.jsx":"fd2ebc928b0f","components/core/Card.jsx":"204d4d6951d9","components/core/IconButton.jsx":"2adcff3b0dfc","components/forms/Checkbox.jsx":"69da351d7f10","components/forms/Input.jsx":"97be888fe7ca","components/forms/Switch.jsx":"a15f1a0cdf0a","components/mail/AIReplyCard.jsx":"d153831063a6","components/mail/Callout.jsx":"b239d1d3086d","components/mail/MailListItem.jsx":"3a1836fd19de","components/navigation/SidebarNavItem.jsx":"6220c2b22482","components/navigation/SmartLaneTile.jsx":"7c4d738bdf06","components/productivity/AttachmentChip.jsx":"fac33edbd793","components/productivity/CalendarEventItem.jsx":"d69e4af5c56d","components/productivity/TaskItem.jsx":"bfe2a2fcbc12","ui_kits/desktop-app/DesktopApp.jsx":"8a159417fdf1","ui_kits/desktop-app/FocusCenter.jsx":"7f028def695e","ui_kits/desktop-app/Onboarding.jsx":"0c5dbb2629cc","ui_kits/desktop-app/Overlays.jsx":"8b94731beb7e","ui_kits/desktop-app/SettingsAndSearch.jsx":"6fd27faa1b6d","ui_kits/mobile-app/MobileApp.jsx":"d4d930abf8ee","ui_kits/website/Pages.jsx":"f98eef22689e","ui_kits/website/WebsiteLanding.jsx":"ba272e51ba65"},"inlinedExternals":[],"unexposedExports":[]} */

(() => {

const __ds_ns = (window.NuvoraDesignSystem_b6ffad = window.NuvoraDesignSystem_b6ffad || {});

const __ds_scope = {};

(__ds_ns.__errors = __ds_ns.__errors || []);

// components/core/Avatar.jsx
try { (() => {
function Avatar({
  initial = 'A',
  color = 'var(--blue-600)',
  size = 36,
  src
}) {
  if (src) return React.createElement('img', {
    src,
    width: size,
    height: size,
    style: {
      borderRadius: '50%',
      objectFit: 'cover'
    }
  });
  return React.createElement('div', {
    style: {
      width: size,
      height: size,
      borderRadius: '50%',
      background: color,
      color: '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontFamily: 'var(--font-sans)',
      fontWeight: 600,
      fontSize: size * 0.4
    }
  }, initial);
}
Object.assign(__ds_scope, { Avatar });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/core/Avatar.jsx", error: String((e && e.message) || e) }); }

// components/core/Badge.jsx
try { (() => {
const tones = {
  neutral: {
    bg: 'var(--surface-sunken)',
    fg: 'var(--ink-700)'
  },
  blue: {
    bg: 'var(--blue-50)',
    fg: 'var(--blue-600)'
  },
  green: {
    bg: 'var(--green-50)',
    fg: 'var(--green-600)'
  },
  violet: {
    bg: 'var(--violet-50)',
    fg: 'var(--violet-600)'
  },
  orange: {
    bg: 'var(--orange-50)',
    fg: 'var(--orange-600)'
  },
  red: {
    bg: 'var(--red-50)',
    fg: 'var(--red-600)'
  }
};
function Badge({
  tone = 'neutral',
  children
}) {
  const t = tones[tone] || tones.neutral;
  return React.createElement('span', {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      height: 22,
      padding: '0 9px',
      borderRadius: 'var(--radius-pill)',
      background: t.bg,
      color: t.fg,
      fontFamily: 'var(--font-sans)',
      fontSize: 12,
      fontWeight: 600
    }
  }, children);
}
Object.assign(__ds_scope, { Badge });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/core/Badge.jsx", error: String((e && e.message) || e) }); }

// components/core/Button.jsx
try { (() => {
function Button({
  variant = 'primary',
  size = 'md',
  icon,
  disabled = false,
  children,
  onClick,
  style
}) {
  const sizes = {
    sm: {
      height: 32,
      padding: '0 14px',
      fontSize: 13
    },
    md: {
      height: 40,
      padding: '0 18px',
      fontSize: 14
    }
  };
  const variants = {
    primary: {
      background: 'var(--blue-600)',
      color: '#fff',
      border: '1px solid transparent'
    },
    secondary: {
      background: '#fff',
      color: 'var(--ink-900)',
      border: '1px solid var(--border-default)'
    },
    ghost: {
      background: 'transparent',
      color: 'var(--ink-700)',
      border: '1px solid transparent'
    },
    dark: {
      background: 'var(--ink-900)',
      color: '#fff',
      border: '1px solid transparent'
    }
  };
  const base = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 8,
    justifyContent: 'center',
    fontFamily: 'var(--font-sans)',
    fontWeight: 600,
    borderRadius: 'var(--radius-pill)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    transition: 'background var(--duration-fast) var(--ease-standard), transform var(--duration-fast) var(--ease-standard)',
    ...sizes[size],
    ...variants[variant],
    ...style
  };
  return React.createElement('button', {
    style: base,
    disabled,
    onClick,
    onMouseDown: e => {
      if (!disabled) e.currentTarget.style.transform = 'scale(0.97)';
    },
    onMouseUp: e => {
      e.currentTarget.style.transform = 'scale(1)';
    }
  }, icon, children);
}
Object.assign(__ds_scope, { Button });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/core/Button.jsx", error: String((e && e.message) || e) }); }

// components/core/Card.jsx
try { (() => {
function Card({
  padding = 'var(--space-6)',
  radius = 'var(--radius-lg)',
  elevated = false,
  tint,
  children,
  style
}) {
  return React.createElement('div', {
    style: {
      background: tint || 'var(--surface-card)',
      borderRadius: radius,
      padding,
      border: elevated ? 'none' : '1px solid var(--border-subtle)',
      boxShadow: elevated ? 'var(--shadow-md)' : 'none',
      fontFamily: 'var(--font-sans)',
      ...style
    }
  }, children);
}
Object.assign(__ds_scope, { Card });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/core/Card.jsx", error: String((e && e.message) || e) }); }

// components/core/IconButton.jsx
try { (() => {
function IconButton({
  icon,
  variant = 'ghost',
  size = 36,
  active = false,
  onClick,
  title
}) {
  const variants = {
    ghost: {
      background: active ? 'var(--blue-50)' : 'transparent',
      color: active ? 'var(--blue-600)' : 'var(--ink-600)'
    },
    filled: {
      background: 'var(--surface-sunken)',
      color: 'var(--ink-700)'
    }
  };
  return React.createElement('button', {
    title,
    onClick,
    style: {
      width: size,
      height: size,
      borderRadius: 'var(--radius-md)',
      border: 'none',
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      cursor: 'pointer',
      transition: 'background var(--duration-fast) var(--ease-standard)',
      ...variants[variant]
    }
  }, icon);
}
Object.assign(__ds_scope, { IconButton });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/core/IconButton.jsx", error: String((e && e.message) || e) }); }

// components/forms/Checkbox.jsx
try { (() => {
function Checkbox({
  checked = false,
  onChange,
  label
}) {
  return React.createElement('label', {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 10,
      cursor: 'pointer',
      fontFamily: 'var(--font-sans)',
      fontSize: 14,
      color: 'var(--ink-800)'
    }
  }, React.createElement('span', {
    onClick: () => onChange && onChange(!checked),
    style: {
      width: 18,
      height: 18,
      borderRadius: 5,
      border: checked ? 'none' : '1.5px solid var(--border-strong)',
      background: checked ? 'var(--green-600)' : '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center'
    }
  }, checked && React.createElement('span', {
    style: {
      color: '#fff',
      fontSize: 11,
      fontWeight: 700
    }
  }, '✓')), label);
}
Object.assign(__ds_scope, { Checkbox });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Checkbox.jsx", error: String((e && e.message) || e) }); }

// components/forms/Input.jsx
try { (() => {
function Input({
  placeholder = 'Search mail, contacts, commands...',
  icon,
  kbd,
  value,
  onChange,
  style
}) {
  return React.createElement('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      height: 40,
      padding: '0 14px',
      background: 'var(--surface-sunken)',
      border: '1px solid var(--border-subtle)',
      borderRadius: 'var(--radius-md)',
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-500)',
      ...style
    }
  }, icon, React.createElement('input', {
    placeholder,
    value,
    onChange,
    style: {
      flex: 1,
      border: 'none',
      outline: 'none',
      background: 'transparent',
      fontSize: 14,
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-900)'
    }
  }), kbd && React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)',
      background: '#fff',
      border: '1px solid var(--border-default)',
      borderRadius: 6,
      padding: '2px 6px'
    }
  }, kbd));
}
Object.assign(__ds_scope, { Input });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Input.jsx", error: String((e && e.message) || e) }); }

// components/forms/Switch.jsx
try { (() => {
function Switch({
  checked = false,
  onChange
}) {
  return React.createElement('button', {
    onClick: () => onChange && onChange(!checked),
    style: {
      width: 44,
      height: 26,
      borderRadius: 'var(--radius-pill)',
      border: 'none',
      cursor: 'pointer',
      padding: 2,
      background: checked ? 'var(--blue-600)' : 'var(--ink-200)',
      transition: 'background var(--duration-standard) var(--ease-standard)',
      display: 'flex',
      justifyContent: checked ? 'flex-end' : 'flex-start'
    }
  }, React.createElement('span', {
    style: {
      width: 22,
      height: 22,
      borderRadius: '50%',
      background: '#fff',
      boxShadow: 'var(--shadow-xs)'
    }
  }));
}
Object.assign(__ds_scope, { Switch });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Switch.jsx", error: String((e && e.message) || e) }); }

// components/mail/AIReplyCard.jsx
try { (() => {
function AIReplyCard({
  tone = 'Friendly',
  draft,
  onInsert,
  onEdit
}) {
  return React.createElement('div', {
    style: {
      background: 'var(--blue-50)',
      border: '1px solid var(--blue-100)',
      borderRadius: 'var(--radius-lg)',
      padding: 'var(--space-5)',
      fontFamily: 'var(--font-sans)',
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }
  }, React.createElement('div', {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center'
    }
  }, React.createElement('span', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      fontSize: 13,
      fontWeight: 600,
      color: 'var(--blue-600)'
    }
  }, '\u2728 AI reply'), React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, 'Tone: ' + tone)), React.createElement('p', {
    style: {
      margin: 0,
      fontSize: 13.5,
      color: 'var(--ink-800)',
      lineHeight: 'var(--leading-normal)',
      whiteSpace: 'pre-line'
    }
  }, draft), React.createElement('div', {
    style: {
      display: 'flex',
      gap: 8
    }
  }, React.createElement('button', {
    onClick: onInsert,
    style: {
      background: 'var(--green-600)',
      color: '#fff',
      border: 'none',
      borderRadius: 'var(--radius-md)',
      padding: '8px 14px',
      fontSize: 13,
      fontWeight: 600,
      cursor: 'pointer'
    }
  }, 'Insert'), React.createElement('button', {
    onClick: onEdit,
    style: {
      background: '#fff',
      color: 'var(--ink-800)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-md)',
      padding: '8px 14px',
      fontSize: 13,
      fontWeight: 600,
      cursor: 'pointer'
    }
  }, 'Edit')), React.createElement('span', {
    style: {
      fontSize: 11.5,
      color: 'var(--ink-500)'
    }
  }, 'AI-generated. Review before sending.'));
}
Object.assign(__ds_scope, { AIReplyCard });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/mail/AIReplyCard.jsx", error: String((e && e.message) || e) }); }

// components/mail/Callout.jsx
try { (() => {
const tones = {
  privacy: {
    bg: 'var(--green-50)',
    fg: 'var(--green-600)'
  },
  info: {
    bg: 'var(--blue-50)',
    fg: 'var(--blue-600)'
  },
  ai: {
    bg: 'var(--violet-50)',
    fg: 'var(--violet-600)'
  }
};
function Callout({
  tone = 'privacy',
  icon,
  title,
  description,
  action
}) {
  const t = tones[tone] || tones.privacy;
  return React.createElement('div', {
    style: {
      background: t.bg,
      borderRadius: 'var(--radius-lg)',
      padding: 'var(--space-5)',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
      fontFamily: 'var(--font-sans)'
    }
  }, React.createElement('span', {
    style: {
      color: t.fg,
      fontSize: 18
    }
  }, icon || '\u2713'), React.createElement('span', {
    style: {
      fontSize: 14,
      fontWeight: 600,
      color: 'var(--ink-900)'
    }
  }, title), description && React.createElement('span', {
    style: {
      fontSize: 13,
      color: 'var(--ink-600)',
      lineHeight: 'var(--leading-normal)'
    }
  }, description), action && React.createElement('span', {
    style: {
      fontSize: 13,
      fontWeight: 600,
      color: t.fg,
      cursor: 'pointer'
    }
  }, action));
}
Object.assign(__ds_scope, { Callout });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/mail/Callout.jsx", error: String((e && e.message) || e) }); }

// components/mail/MailListItem.jsx
try { (() => {
function MailListItem({
  avatarInitial = 'S',
  avatarColor = 'var(--blue-600)',
  sender,
  subject,
  preview,
  time,
  unread = false,
  selected = false,
  badge
}) {
  return React.createElement('div', {
    style: {
      display: 'flex',
      gap: 12,
      padding: '12px 14px',
      borderRadius: 'var(--radius-md)',
      cursor: 'pointer',
      background: selected ? 'var(--blue-50)' : 'transparent',
      alignItems: 'flex-start'
    }
  }, React.createElement('span', {
    style: {
      position: 'relative',
      flexShrink: 0
    }
  }, React.createElement('span', {
    style: {
      width: 32,
      height: 32,
      borderRadius: '50%',
      background: avatarColor,
      color: '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 13,
      fontWeight: 600,
      fontFamily: 'var(--font-sans)'
    }
  }, avatarInitial), unread && React.createElement('span', {
    style: {
      position: 'absolute',
      top: -2,
      right: -2,
      width: 8,
      height: 8,
      borderRadius: '50%',
      background: 'var(--blue-600)',
      border: '2px solid #fff'
    }
  })), React.createElement('span', {
    style: {
      flex: 1,
      minWidth: 0,
      fontFamily: 'var(--font-sans)'
    }
  }, React.createElement('span', {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      gap: 8
    }
  }, React.createElement('span', {
    style: {
      fontSize: 14,
      fontWeight: 600,
      color: 'var(--ink-900)'
    }
  }, sender), React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)',
      flexShrink: 0
    }
  }, time)), React.createElement('span', {
    style: {
      display: 'block',
      fontSize: 13,
      fontWeight: 500,
      color: 'var(--ink-800)'
    }
  }, subject), React.createElement('span', {
    style: {
      display: 'block',
      fontSize: 12.5,
      color: 'var(--ink-500)',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis'
    }
  }, preview), badge && React.createElement('span', {
    style: {
      display: 'inline-block',
      marginTop: 4
    }
  }, badge)));
}
Object.assign(__ds_scope, { MailListItem });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/mail/MailListItem.jsx", error: String((e && e.message) || e) }); }

// components/navigation/SidebarNavItem.jsx
try { (() => {
function SidebarNavItem({
  icon,
  label,
  count,
  dotColor,
  active = false,
  onClick
}) {
  return React.createElement('div', {
    onClick,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      height: 36,
      padding: '0 10px',
      borderRadius: 'var(--radius-md)',
      background: active ? 'var(--blue-50)' : 'transparent',
      color: active ? 'var(--blue-600)' : 'var(--ink-700)',
      fontFamily: 'var(--font-sans)',
      fontSize: 14,
      fontWeight: active ? 600 : 500,
      cursor: 'pointer'
    }
  }, dotColor && React.createElement('span', {
    style: {
      width: 8,
      height: 8,
      borderRadius: '50%',
      background: dotColor,
      flexShrink: 0
    }
  }), icon, React.createElement('span', {
    style: {
      flex: 1
    }
  }, label), count != null && React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, count));
}
Object.assign(__ds_scope, { SidebarNavItem });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/navigation/SidebarNavItem.jsx", error: String((e && e.message) || e) }); }

// components/navigation/SmartLaneTile.jsx
try { (() => {
function SmartLaneTile({
  icon,
  label,
  count,
  tone = 'blue'
}) {
  const tones = {
    blue: 'var(--blue-600)',
    green: 'var(--green-600)',
    orange: 'var(--orange-500)',
    red: 'var(--red-500)',
    violet: 'var(--violet-600)'
  };
  return React.createElement('div', {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 6,
      padding: '12px 14px',
      borderRadius: 'var(--radius-lg)',
      border: '1px solid var(--border-subtle)',
      background: '#fff',
      minWidth: 96,
      fontFamily: 'var(--font-sans)'
    }
  }, React.createElement('span', {
    style: {
      color: tones[tone] || tones.blue,
      fontSize: 16
    }
  }, icon), React.createElement('span', {
    style: {
      fontSize: 13,
      fontWeight: 600,
      color: 'var(--ink-900)'
    }
  }, label), React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, count));
}
Object.assign(__ds_scope, { SmartLaneTile });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/navigation/SmartLaneTile.jsx", error: String((e && e.message) || e) }); }

// components/productivity/AttachmentChip.jsx
try { (() => {
function AttachmentChip({
  name,
  size,
  kind = 'pdf'
}) {
  const colors = {
    pdf: 'var(--red-500)',
    xlsx: 'var(--green-600)',
    doc: 'var(--blue-600)',
    img: 'var(--violet-600)'
  };
  return React.createElement('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '8px 12px',
      border: '1px solid var(--border-subtle)',
      borderRadius: 'var(--radius-md)',
      fontFamily: 'var(--font-sans)',
      minWidth: 160
    }
  }, React.createElement('span', {
    style: {
      width: 28,
      height: 28,
      borderRadius: 6,
      background: colors[kind] || colors.pdf,
      color: '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 10,
      fontWeight: 700,
      flexShrink: 0
    }
  }, kind.toUpperCase().slice(0, 3)), React.createElement('span', {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, React.createElement('span', {
    style: {
      display: 'block',
      fontSize: 13,
      fontWeight: 600,
      color: 'var(--ink-900)',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis'
    }
  }, name), React.createElement('span', {
    style: {
      display: 'block',
      fontSize: 11.5,
      color: 'var(--ink-500)'
    }
  }, size)));
}
Object.assign(__ds_scope, { AttachmentChip });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/productivity/AttachmentChip.jsx", error: String((e && e.message) || e) }); }

// components/productivity/CalendarEventItem.jsx
try { (() => {
function CalendarEventItem({
  title,
  time,
  live = false
}) {
  return React.createElement('div', {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
      padding: '8px 0',
      borderBottom: '1px solid var(--border-subtle)',
      fontFamily: 'var(--font-sans)'
    }
  }, React.createElement('span', {
    style: {
      fontSize: 13.5,
      fontWeight: 600,
      color: 'var(--ink-900)'
    }
  }, title), React.createElement('span', {
    style: {
      fontSize: 12,
      color: live ? 'var(--green-600)' : 'var(--ink-500)',
      fontWeight: live ? 600 : 400
    }
  }, time));
}
Object.assign(__ds_scope, { CalendarEventItem });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/productivity/CalendarEventItem.jsx", error: String((e && e.message) || e) }); }

// components/productivity/TaskItem.jsx
try { (() => {
function TaskItem({
  label,
  due,
  done = false,
  onToggle
}) {
  return React.createElement('div', {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '8px 0',
      fontFamily: 'var(--font-sans)'
    }
  }, React.createElement('span', {
    onClick: () => onToggle && onToggle(!done),
    style: {
      width: 17,
      height: 17,
      borderRadius: '50%',
      border: done ? 'none' : '1.5px solid var(--border-strong)',
      background: done ? 'var(--green-600)' : '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0,
      cursor: 'pointer'
    }
  }, done && React.createElement('span', {
    style: {
      color: '#fff',
      fontSize: 10
    }
  }, '✓')), React.createElement('span', {
    style: {
      flex: 1,
      fontSize: 13.5,
      color: done ? 'var(--ink-500)' : 'var(--ink-800)',
      textDecoration: done ? 'line-through' : 'none'
    }
  }, label), due && React.createElement('span', {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, due));
}
Object.assign(__ds_scope, { TaskItem });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/productivity/TaskItem.jsx", error: String((e && e.message) || e) }); }

// ui_kits/desktop-app/DesktopApp.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const {
  Button,
  IconButton,
  Badge,
  Avatar,
  SidebarNavItem,
  Input,
  AIReplyCard,
  Callout,
  MailListItem,
  TaskItem,
  CalendarEventItem,
  AttachmentChip
} = window.NuvoraDesignSystem_b6ffad;
const ic = (name, size = 16) => /*#__PURE__*/React.createElement("img", {
  src: `https://unpkg.com/lucide-static@latest/icons/${name}.svg`,
  width: size,
  height: size,
  style: {
    display: 'block'
  },
  alt: ""
});
const MAIL = [{
  id: 1,
  avatarInitial: 'S',
  avatarColor: 'var(--blue-600)',
  sender: 'Stripe',
  subject: 'Invoice for April',
  preview: 'Your invoice is ready to download.',
  time: '10:24 AM',
  unread: true,
  badgeTone: 'orange',
  badgeLabel: 'Finance',
  body: 'Hi Olena,\n\nYour invoice for April is ready to download.\n\nAmount due: $149.00 USD',
  from: 'Stripe <billing@stripe.com>'
}, {
  id: 2,
  avatarInitial: 'O',
  avatarColor: 'var(--green-600)',
  sender: 'Olena',
  subject: 'Design review',
  preview: 'Can we align on the dashboard v2?',
  time: '09:42 AM',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work',
  body: 'Hi team,\n\nSharing the latest mockups for the dashboard. Let me know your thoughts.\n\nBest,\nOlena',
  from: 'Olena <olena@nuvora.com>'
}, {
  id: 3,
  avatarInitial: 'G',
  avatarColor: 'var(--ink-700)',
  sender: 'GitHub',
  subject: 'Build passed',
  preview: 'All checks have passed successfully.',
  time: '08:30 AM',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work',
  body: 'All checks have passed successfully on main.',
  from: 'GitHub <notifications@github.com>'
}, {
  id: 4,
  avatarInitial: 'A',
  avatarColor: 'var(--orange-500)',
  sender: 'Anna',
  subject: 'Meeting notes',
  preview: "Here's the recap of this morning.",
  time: 'Yesterday',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work',
  body: "Here's the recap of this morning's call.",
  from: 'Anna <anna@nuvora.com>'
}];
function TopBar({
  onCompose,
  onPalette,
  view,
  setView
}) {
  const VIEWS = [{
    id: 'inbox',
    icon: 'inbox',
    t: 'Inbox'
  }, {
    id: 'focus',
    icon: 'columns-3',
    t: 'Focus Center'
  }, {
    id: 'search',
    icon: 'search',
    t: 'Search'
  }, {
    id: 'settings',
    icon: 'settings',
    t: 'Settings'
  }, {
    id: 'onboarding',
    icon: 'sparkles',
    t: 'First run'
  }];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 12,
      padding: '10px 16px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 2,
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-md)',
      padding: 3,
      flexShrink: 0
    }
  }, VIEWS.map(v => /*#__PURE__*/React.createElement("span", {
    key: v.id,
    title: v.t,
    onClick: () => setView(v.id),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      padding: '5px 9px',
      borderRadius: 7,
      cursor: 'pointer',
      fontSize: 12.5,
      fontWeight: 600,
      background: view === v.id ? '#fff' : 'transparent',
      color: view === v.id ? 'var(--blue-600)' : 'var(--ink-600)',
      boxShadow: view === v.id ? 'var(--shadow-xs)' : 'none'
    }
  }, ic(v.icon, 14), v.t))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 120,
      maxWidth: 300
    },
    onClick: onPalette
  }, /*#__PURE__*/React.createElement(Input, {
    icon: ic('search', 16),
    kbd: "\u2318K"
  })), /*#__PURE__*/React.createElement(Button, {
    size: "sm",
    variant: "primary",
    icon: ic('pencil', 14),
    onClick: onCompose
  }, "Compose"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 5,
      fontSize: 12,
      color: 'var(--green-600)',
      fontWeight: 600,
      whiteSpace: 'nowrap'
    }
  }, ic('shield-check', 15), " Privacy first"), /*#__PURE__*/React.createElement(Avatar, {
    initial: "O",
    color: "var(--blue-600)",
    size: 30
  })));
}
const ACCOUNTS = [{
  label: 'All accounts',
  count: 42,
  dot: null
}, {
  label: 'Work',
  count: 12,
  dot: 'var(--blue-600)'
}, {
  label: 'Personal',
  count: 18,
  dot: 'var(--green-600)'
}, {
  label: 'Finance',
  count: 6,
  dot: 'var(--orange-500)'
}];
const LANES = [{
  label: 'Inbox',
  count: 12,
  icon: 'inbox'
}, {
  label: 'Today',
  count: 8,
  icon: 'calendar'
}, {
  label: 'Waiting',
  count: 5,
  icon: 'clock'
}, {
  label: 'Sent',
  count: null,
  icon: 'send'
}, {
  label: 'Drafts',
  count: 3,
  icon: 'file-text'
}, {
  label: 'Snoozed',
  count: null,
  icon: 'alarm-clock'
}, {
  label: 'Mentions',
  count: null,
  icon: 'at-sign'
}, {
  label: 'Attachments',
  count: null,
  icon: 'paperclip'
}, {
  label: 'Newsletters',
  count: 6,
  icon: 'mail'
}, {
  label: 'Purchases',
  count: 2,
  icon: 'shopping-bag'
}, {
  label: 'Travel',
  count: 1,
  icon: 'plane'
}];
function Sidebar({
  active,
  setActive
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      width: 220,
      borderRight: '1px solid var(--border-subtle)',
      padding: 12,
      display: 'flex',
      flexDirection: 'column',
      gap: 16,
      flexShrink: 0,
      overflowY: 'auto'
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      fontWeight: 700,
      color: 'var(--ink-500)',
      textTransform: 'uppercase',
      letterSpacing: '0.03em',
      padding: '4px 10px'
    }
  }, "Accounts"), ACCOUNTS.map(a => /*#__PURE__*/React.createElement(SidebarNavItem, {
    key: a.label,
    label: a.label,
    count: a.count,
    dotColor: a.dot
  }))), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      fontWeight: 700,
      color: 'var(--ink-500)',
      textTransform: 'uppercase',
      letterSpacing: '0.03em',
      padding: '4px 10px'
    }
  }, "Smart lanes"), LANES.map(l => /*#__PURE__*/React.createElement(SidebarNavItem, {
    key: l.label,
    label: l.label,
    count: l.count,
    icon: ic(l.icon, 15),
    active: active === l.label,
    onClick: () => setActive(l.label)
  })), /*#__PURE__*/React.createElement(SidebarNavItem, {
    label: "More lanes",
    icon: ic('chevron-down', 15)
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 'auto',
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement(Callout, {
    tone: "privacy",
    icon: ic('lock', 16),
    title: "Your data stays on your device",
    description: "End-to-end encrypted. We don't collect or sell your data.",
    action: "Learn more"
  })));
}
function MailList({
  selected,
  setSelected
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      width: 340,
      borderRight: '1px solid var(--border-subtle)',
      padding: 8,
      overflowY: 'auto',
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '8px 10px',
      fontSize: 15,
      fontWeight: 700
    }
  }, "Inbox ", /*#__PURE__*/React.createElement("span", {
    style: {
      color: 'var(--ink-500)',
      fontWeight: 500,
      fontSize: 13
    }
  }, "12")), MAIL.map(m => /*#__PURE__*/React.createElement("div", {
    key: m.id,
    onClick: () => setSelected(m.id)
  }, /*#__PURE__*/React.createElement(MailListItem, _extends({}, m, {
    badge: /*#__PURE__*/React.createElement(Badge, {
      tone: m.badgeTone
    }, m.badgeLabel),
    selected: selected === m.id
  })))));
}
function ReadingPane({
  mail
}) {
  if (!mail) return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  });
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      padding: 20,
      overflowY: 'auto',
      minWidth: 360
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      marginBottom: 16
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 17,
      fontWeight: 700
    }
  }, mail.subject), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      color: 'var(--ink-500)',
      marginTop: 4
    }
  }, mail.from)), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 6
    }
  }, /*#__PURE__*/React.createElement(IconButton, {
    icon: ic('archive', 16),
    title: "Archive"
  }), /*#__PURE__*/React.createElement(IconButton, {
    icon: ic('alarm-clock', 16),
    title: "Snooze"
  }), /*#__PURE__*/React.createElement(IconButton, {
    icon: ic('trash-2', 16),
    title: "Delete"
  }))), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14,
      color: 'var(--ink-800)',
      lineHeight: 1.6,
      whiteSpace: 'pre-line',
      marginBottom: 16
    }
  }, mail.body), mail.id === 1 && /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 10,
      marginBottom: 20
    }
  }, /*#__PURE__*/React.createElement(AttachmentChip, {
    name: "invoice_2024-04.pdf",
    size: "245 KB",
    kind: "pdf"
  }), /*#__PURE__*/React.createElement(AttachmentChip, {
    name: "receipt_2024-04.pdf",
    size: "128 KB",
    kind: "pdf"
  })), /*#__PURE__*/React.createElement(AIReplyCard, {
    tone: "Friendly",
    draft: "Thanks, " + mail.sender + "!\nThe layout looks great — I especially like the new metrics block.\nA couple of questions below."
  }));
}
function RightPanel({
  onFocus
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      width: 260,
      borderLeft: '1px solid var(--border-subtle)',
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 16,
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 700,
      marginBottom: 4,
      display: 'flex',
      alignItems: 'center',
      gap: 6
    }
  }, ic('calendar', 15), " Calendar"), /*#__PURE__*/React.createElement(CalendarEventItem, {
    title: "Project sync",
    time: "08:00 \u2013 08:30"
  }), /*#__PURE__*/React.createElement(CalendarEventItem, {
    title: "Design review",
    time: "10:30 \u2013 11:30"
  }), /*#__PURE__*/React.createElement(CalendarEventItem, {
    title: "Client call",
    time: "In 6 min",
    live: true
  })), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 700,
      marginBottom: 4,
      display: 'flex',
      alignItems: 'center',
      gap: 6
    }
  }, ic('circle-check', 15), " Tasks"), /*#__PURE__*/React.createElement(TaskItem, {
    label: "Review Q2 report",
    due: "Today"
  }), /*#__PURE__*/React.createElement(TaskItem, {
    label: "Follow up with Anna",
    due: "Today"
  }), /*#__PURE__*/React.createElement(TaskItem, {
    label: "Prepare deck",
    due: "Tomorrow"
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-lg)',
      padding: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 700,
      marginBottom: 4
    }
  }, "Focus mode"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: 'var(--ink-600)',
      marginBottom: 8
    }
  }, "Hide everything except what matters right now."), /*#__PURE__*/React.createElement(Button, {
    size: "sm",
    variant: "secondary",
    onClick: onFocus
  }, "Enter focus mode")));
}
function DesktopApp() {
  const [active, setActive] = React.useState('Inbox');
  const [selected, setSelected] = React.useState(1);
  const [view, setView] = React.useState('inbox');
  const [overlay, setOverlay] = React.useState(null);
  const mail = MAIL.find(m => m.id === selected);
  React.useEffect(() => {
    const h = e => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOverlay('palette');
      }
      if (e.key === 'Escape') setOverlay(null);
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const body = () => {
    if (view === 'focus') return /*#__PURE__*/React.createElement(window.FocusCenter, null);
    if (view === 'settings') return /*#__PURE__*/React.createElement(window.SettingsScreen, null);
    if (view === 'search') return /*#__PURE__*/React.createElement(window.SearchResults, null);
    if (view === 'onboarding') return /*#__PURE__*/React.createElement(window.Onboarding, {
      onFinish: () => setView('inbox')
    });
    return /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(Sidebar, {
      active: active,
      setActive: setActive
    }), /*#__PURE__*/React.createElement(MailList, {
      selected: selected,
      setSelected: setSelected
    }), /*#__PURE__*/React.createElement(ReadingPane, {
      mail: mail
    }), /*#__PURE__*/React.createElement(RightPanel, {
      onFocus: () => setOverlay('focus')
    }));
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-900)',
      background: '#fff',
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      position: 'relative'
    }
  }, /*#__PURE__*/React.createElement(TopBar, {
    view: view,
    setView: setView,
    onCompose: () => setOverlay('compose'),
    onPalette: () => setOverlay('palette')
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flex: 1,
      minHeight: 0
    }
  }, body()), overlay === 'palette' && /*#__PURE__*/React.createElement(window.CommandPalette, {
    onClose: () => setOverlay(null)
  }), overlay === 'compose' && /*#__PURE__*/React.createElement(window.ComposeModal, {
    onClose: () => setOverlay(null)
  }), overlay === 'focus' && /*#__PURE__*/React.createElement(window.FocusModeOverlay, {
    onClose: () => setOverlay(null)
  }));
}
window.DesktopApp = DesktopApp;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/desktop-app/DesktopApp.jsx", error: String((e && e.message) || e) }); }

// ui_kits/desktop-app/FocusCenter.jsx
try { (() => {
// Focus Center — the lane-column board view from concept_03_desktop_app_focus_center.png
const FC_COLUMNS = [{
  title: 'Now',
  count: 12,
  items: [{
    initial: 'O',
    color: 'var(--green-600)',
    sender: 'Olena',
    time: '10:24 AM',
    subject: 'Design review',
    preview: 'Can we align on the dashboard v2?'
  }, {
    initial: 'G',
    color: 'var(--ink-700)',
    sender: 'GitHub',
    time: '08:30 AM',
    subject: 'Build passed',
    preview: 'All checks have passed successfully.'
  }, {
    initial: 'C',
    color: 'var(--blue-600)',
    sender: 'Calendar',
    time: '08:12 AM',
    subject: 'Project sync',
    preview: 'Meeting in 15 minutes'
  }, {
    initial: 'A',
    color: 'var(--orange-500)',
    sender: 'Anna',
    time: 'Yesterday',
    subject: 'Meeting notes',
    preview: "Here's the recap of this morning."
  }]
}, {
  title: 'Waiting',
  count: 5,
  items: [{
    initial: 'S',
    color: 'var(--blue-600)',
    sender: 'Stripe',
    time: '10:24 AM',
    subject: 'Invoice for April',
    preview: 'Your invoice is ready to download.'
  }, {
    initial: 'B',
    color: 'var(--ink-700)',
    sender: 'Bank',
    time: 'Yesterday',
    subject: 'Payment confirmed',
    preview: 'Your transfer was successful.'
  }, {
    initial: 'T',
    color: 'var(--blue-500)',
    sender: 'Traveloka',
    time: 'May 19',
    subject: 'Your trip to Bali',
    preview: 'E-ticket and itinerary attached.'
  }]
}, {
  title: 'Newsletters',
  count: 6,
  items: [{
    initial: 'T',
    color: 'var(--violet-600)',
    sender: 'Tech Brew',
    time: 'Today',
    subject: 'The latest in tech'
  }, {
    initial: 'U',
    color: 'var(--green-600)',
    sender: 'UX Collective',
    time: 'Yesterday',
    subject: 'Design insights'
  }, {
    initial: 'P',
    color: 'var(--red-500)',
    sender: 'Product Hunt',
    time: 'Yesterday',
    subject: 'Top products'
  }, {
    initial: 'M',
    color: 'var(--blue-600)',
    sender: 'Mindful Monday',
    time: 'May 18',
    subject: 'A weekly dose of calm'
  }]
}, {
  title: 'Snoozed',
  count: 3,
  items: [{
    initial: 'C',
    color: 'var(--ink-700)',
    sender: 'Client follow-up',
    time: 'Snoozed 2d',
    subject: 'Follow up next week'
  }, {
    initial: 'Q',
    color: 'var(--blue-600)',
    sender: 'Q2 report',
    time: 'Snoozed 5d',
    subject: 'Review on Friday'
  }, {
    initial: 'W',
    color: 'var(--violet-600)',
    sender: 'Website update',
    time: 'Snoozed 7d',
    subject: 'Check with dev team'
  }]
}];
function FocusCenter() {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Card
  } = NS;
  const [picked, setPicked] = React.useState('Olena');
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      display: 'flex',
      gap: 12,
      padding: 16,
      overflowX: 'auto',
      background: 'var(--surface-bg)',
      minWidth: 0
    }
  }, FC_COLUMNS.map(col => /*#__PURE__*/React.createElement("div", {
    key: col.title,
    style: {
      flex: '1 1 240px',
      minWidth: 220,
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      padding: '0 4px'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 14.5,
      fontWeight: 700
    }
  }, col.title), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12.5,
      color: 'var(--ink-500)'
    }
  }, col.count), /*#__PURE__*/React.createElement("span", {
    style: {
      marginLeft: 'auto',
      fontSize: 16,
      color: 'var(--ink-500)',
      cursor: 'pointer'
    }
  }, "+")), col.items.map(it => /*#__PURE__*/React.createElement("div", {
    key: it.sender + it.subject,
    onClick: () => setPicked(it.sender),
    style: {
      cursor: 'pointer'
    }
  }, /*#__PURE__*/React.createElement(Card, {
    padding: "12px 14px",
    style: {
      border: picked === it.sender ? '1.5px solid var(--blue-500)' : '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      marginBottom: 6
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 22,
      height: 22,
      borderRadius: '50%',
      background: it.color,
      color: '#fff',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      fontSize: 10.5,
      fontWeight: 600
    }
  }, it.initial), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 13,
      fontWeight: 600,
      flex: 1,
      minWidth: 0,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    }
  }, it.sender), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 11.5,
      color: 'var(--ink-500)',
      flexShrink: 0
    }
  }, it.time)), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 500,
      marginBottom: 2
    }
  }, it.subject), it.preview && /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: 'var(--ink-500)',
      lineHeight: 1.4
    }
  }, it.preview)))), col.title === 'Now' && /*#__PURE__*/React.createElement("div", {
    style: {
      background: 'var(--green-50)',
      color: 'var(--green-600)',
      fontSize: 12.5,
      fontWeight: 600,
      borderRadius: 'var(--radius-md)',
      padding: '10px 12px'
    }
  }, "All caught up! \u2728"))));
}
window.FocusCenter = FocusCenter;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/desktop-app/FocusCenter.jsx", error: String((e && e.message) || e) }); }

// ui_kits/desktop-app/Onboarding.jsx
try { (() => {
// First-run flow from concept doc §14: Welcome → Add account → Privacy → Import → Smart lanes → First value
const STEPS = ['Welcome', 'Add account', 'Privacy', 'Import', 'Smart lanes'];
function Onboarding({
  onFinish
}) {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Button,
    Card,
    Callout,
    Checkbox,
    SmartLaneTile
  } = NS;
  const icon = (n, s = 18) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const [step, setStep] = React.useState(0);
  const [lanes, setLanes] = React.useState({
    'Needs reply': true,
    'Attachments': true,
    'Newsletters': true,
    'Waiting': false
  });
  const next = () => step < STEPS.length - 1 ? setStep(step + 1) : onFinish && onFinish();
  const bodies = [/*#__PURE__*/React.createElement("div", {
    key: "w",
    style: {
      textAlign: 'center',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 14
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: "../../assets/logo-mark.svg",
    width: 52,
    alt: ""
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 28,
      fontWeight: 700,
      letterSpacing: '-0.02em'
    }
  }, "Welcome to Nuvora"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 15,
      color: 'var(--ink-600)',
      maxWidth: 400,
      lineHeight: 1.5,
      margin: 0
    }
  }, "No ads. No tracking. Free core. All your accounts, calendar, and replies in one calm workspace."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 16,
      marginTop: 4,
      fontSize: 13,
      color: 'var(--ink-600)'
    }
  }, ['No ads', 'No tracking', 'Works offline', 'Yours forever'].map(t => /*#__PURE__*/React.createElement("span", {
    key: t,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 5
    }
  }, icon('check-circle', 15), t)))), /*#__PURE__*/React.createElement("div", {
    key: "a",
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 22,
      fontWeight: 700
    }
  }, "Add your first account"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14,
      color: 'var(--ink-600)',
      margin: 0
    }
  }, "Connect as many accounts as you like \u2014 there's no limit on the free core."), [{
    n: 'Gmail',
    i: 'mail'
  }, {
    n: 'Outlook',
    i: 'mail'
  }, {
    n: 'IMAP / SMTP',
    i: 'server'
  }].map(p => /*#__PURE__*/React.createElement(Card, {
    key: p.n,
    padding: "14px 16px",
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 12,
      cursor: 'pointer'
    }
  }, icon(p.i, 20), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 14.5,
      fontWeight: 600,
      flex: 1
    }
  }, p.n), icon('chevron-right', 16)))), /*#__PURE__*/React.createElement("div", {
    key: "p",
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 22,
      fontWeight: 700
    }
  }, "Where your data lives"), /*#__PURE__*/React.createElement(Callout, {
    tone: "privacy",
    icon: icon('lock', 18),
    title: "Local-first by design",
    description: "Mail is indexed and stored on this device. Credentials are encrypted. Nothing is sent to a server you didn't choose."
  }), /*#__PURE__*/React.createElement(Callout, {
    tone: "ai",
    icon: icon('sparkles', 18),
    title: "AI is opt-in and explained",
    description: "AI drafts run on-device where possible. If a request needs the cloud, Nuvora tells you before it happens."
  })), /*#__PURE__*/React.createElement("div", {
    key: "i",
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 22,
      fontWeight: 700
    }
  }, "Indexing your inbox"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14,
      color: 'var(--ink-600)',
      margin: 0
    }
  }, "You can start working right away \u2014 sync continues in the background."), /*#__PURE__*/React.createElement("div", {
    style: {
      height: 8,
      borderRadius: 99,
      background: 'var(--surface-sunken)',
      overflow: 'hidden'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: '62%',
      height: '100%',
      background: 'var(--blue-600)'
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      fontSize: 12.5,
      color: 'var(--ink-500)'
    }
  }, /*#__PURE__*/React.createElement("span", null, "12,480 of 20,100 messages"), /*#__PURE__*/React.createElement("span", null, "62%"))), /*#__PURE__*/React.createElement("div", {
    key: "l",
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 14
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 22,
      fontWeight: 700
    }
  }, "Choose your smart lanes"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14,
      color: 'var(--ink-600)',
      margin: 0
    }
  }, "Lanes organise mail by what it needs from you, not by folder."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }
  }, Object.keys(lanes).map(l => /*#__PURE__*/React.createElement(Card, {
    key: l,
    padding: "12px 16px",
    style: {
      display: 'flex',
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement(Checkbox, {
    checked: lanes[l],
    onChange: v => setLanes({
      ...lanes,
      [l]: v
    }),
    label: l
  })))))];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'var(--surface-bg)',
      fontFamily: 'var(--font-sans)',
      padding: 24,
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 520,
      maxWidth: '100%'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 6,
      marginBottom: 20
    }
  }, STEPS.map((s, i) => /*#__PURE__*/React.createElement("div", {
    key: s,
    style: {
      flex: 1,
      height: 4,
      borderRadius: 99,
      background: i <= step ? 'var(--blue-600)' : 'var(--ink-200)'
    }
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      background: '#fff',
      border: '1px solid var(--border-subtle)',
      borderRadius: 'var(--radius-xl)',
      padding: '28px 26px',
      boxShadow: 'var(--shadow-sm)'
    }
  }, bodies[step], /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      marginTop: 24
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    onClick: next
  }, step === STEPS.length - 1 ? 'Open my inbox' : 'Continue'), step > 0 && /*#__PURE__*/React.createElement(Button, {
    variant: "ghost",
    size: "sm",
    onClick: () => setStep(step - 1)
  }, "Back"), /*#__PURE__*/React.createElement("span", {
    style: {
      marginLeft: 'auto',
      fontSize: 12.5,
      color: 'var(--ink-500)'
    }
  }, "Step ", step + 1, " of ", STEPS.length, " \xB7 ", STEPS[step])))));
}
window.Onboarding = Onboarding;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/desktop-app/Onboarding.jsx", error: String((e && e.message) || e) }); }

// ui_kits/desktop-app/Overlays.jsx
try { (() => {
// Command palette (⌘K) + Compose modal + Focus mode overlay
const PALETTE_ITEMS = [{
  icon: 'sparkles',
  label: 'Reply with AI',
  desc: 'Generate a reply to this conversation'
}, {
  icon: 'list-todo',
  label: 'Create task',
  desc: 'Turn this into a task'
}, {
  icon: 'alarm-clock',
  label: 'Snooze 2 days',
  desc: 'Remind me later'
}, {
  icon: 'archive',
  label: 'Archive',
  desc: 'Move this to archive'
}, {
  icon: 'maximize-2',
  label: 'Open in full view',
  desc: 'Expand this conversation'
}];
function Overlay({
  onClose,
  children,
  width = 520,
  align = 'center'
}) {
  return /*#__PURE__*/React.createElement("div", {
    onClick: onClose,
    style: {
      position: 'absolute',
      inset: 0,
      background: 'rgba(11,20,28,0.28)',
      display: 'flex',
      alignItems: align === 'center' ? 'center' : 'flex-start',
      justifyContent: 'center',
      paddingTop: align === 'center' ? 0 : 80,
      zIndex: 50
    }
  }, /*#__PURE__*/React.createElement("div", {
    onClick: e => e.stopPropagation(),
    style: {
      width,
      maxWidth: '92%',
      background: '#fff',
      borderRadius: 'var(--radius-xl)',
      boxShadow: 'var(--shadow-lg)',
      overflow: 'hidden'
    }
  }, children));
}
function CommandPalette({
  onClose
}) {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const icon = (n, s = 17) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const [q, setQ] = React.useState('');
  const [sel, setSel] = React.useState(0);
  const items = PALETTE_ITEMS.filter(i => i.label.toLowerCase().includes(q.toLowerCase()));
  return /*#__PURE__*/React.createElement(Overlay, {
    onClose: onClose,
    align: "top"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '14px 18px',
      borderBottom: '1px solid var(--border-subtle)',
      display: 'flex',
      alignItems: 'center',
      gap: 10
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12,
      fontWeight: 600,
      color: 'var(--ink-500)'
    }
  }, "\u2318K"), /*#__PURE__*/React.createElement("input", {
    autoFocus: true,
    value: q,
    onChange: e => {
      setQ(e.target.value);
      setSel(0);
    },
    placeholder: "What would you like to do?",
    style: {
      flex: 1,
      border: 'none',
      outline: 'none',
      fontSize: 15,
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-900)'
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 6
    }
  }, items.map((it, i) => /*#__PURE__*/React.createElement("div", {
    key: it.label,
    onMouseEnter: () => setSel(i),
    style: {
      display: 'flex',
      gap: 12,
      alignItems: 'center',
      padding: '10px 12px',
      borderRadius: 'var(--radius-md)',
      background: sel === i ? 'var(--blue-50)' : 'transparent',
      cursor: 'pointer'
    }
  }, icon(it.icon), /*#__PURE__*/React.createElement("span", null, /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 13.5,
      fontWeight: 600
    }
  }, it.label), /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 12.5,
      color: 'var(--ink-500)'
    }
  }, it.desc)))), items.length === 0 && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '16px 12px',
      fontSize: 13,
      color: 'var(--ink-500)'
    }
  }, "No commands match \u201C", q, "\u201D.")));
}
function ComposeModal({
  onClose
}) {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Button,
    Badge
  } = NS;
  const icon = (n, s = 15) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const [aiOpen, setAiOpen] = React.useState(false);
  const row = {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '11px 18px',
    borderBottom: '1px solid var(--border-subtle)',
    fontSize: 13.5
  };
  const label = {
    color: 'var(--ink-500)',
    width: 44,
    flexShrink: 0
  };
  const inp = {
    flex: 1,
    border: 'none',
    outline: 'none',
    fontSize: 13.5,
    fontFamily: 'var(--font-sans)'
  };
  return /*#__PURE__*/React.createElement(Overlay, {
    onClose: onClose,
    width: 640
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '14px 18px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 15,
      fontWeight: 700
    }
  }, "New message"), /*#__PURE__*/React.createElement("span", {
    onClick: onClose,
    style: {
      cursor: 'pointer',
      color: 'var(--ink-500)'
    }
  }, "\u2715")), /*#__PURE__*/React.createElement("div", {
    style: row
  }, /*#__PURE__*/React.createElement("span", {
    style: label
  }, "From"), /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8
    }
  }, "olena@nuvora.com ", /*#__PURE__*/React.createElement(Badge, {
    tone: "blue"
  }, "Work"))), /*#__PURE__*/React.createElement("div", {
    style: row
  }, /*#__PURE__*/React.createElement("span", {
    style: label
  }, "To"), /*#__PURE__*/React.createElement("input", {
    style: inp,
    defaultValue: "olena@nuvora.com"
  })), /*#__PURE__*/React.createElement("div", {
    style: row
  }, /*#__PURE__*/React.createElement("span", {
    style: label
  }, "Subject"), /*#__PURE__*/React.createElement("input", {
    style: inp,
    defaultValue: "Re: Design review"
  })), /*#__PURE__*/React.createElement("textarea", {
    style: {
      width: '100%',
      minHeight: 150,
      border: 'none',
      outline: 'none',
      padding: '16px 18px',
      fontSize: 13.5,
      fontFamily: 'var(--font-sans)',
      lineHeight: 1.6,
      resize: 'none',
      boxSizing: 'border-box'
    },
    defaultValue: "Hi Olena,\n\nThanks for sharing the mockups — the layout looks great."
  }), aiOpen && /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 18px 16px'
    }
  }, /*#__PURE__*/React.createElement(NS.AIReplyCard, {
    tone: "Friendly",
    draft: "Thanks, Olena!\nThe layout looks great — I especially like the new metrics block.",
    onInsert: () => setAiOpen(false)
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '14px 18px',
      borderTop: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    size: "sm"
  }, "Send"), /*#__PURE__*/React.createElement(Button, {
    variant: "secondary",
    size: "sm",
    icon: icon('sparkles'),
    onClick: () => setAiOpen(v => !v)
  }, "Draft with AI"), /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'flex',
      gap: 12,
      marginLeft: 'auto',
      color: 'var(--ink-500)'
    }
  }, icon('paperclip', 17), icon('smile', 17), icon('trash-2', 17))));
}
function FocusModeOverlay({
  onClose
}) {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Button
  } = NS;
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'absolute',
      inset: 0,
      background: 'var(--surface-bg)',
      zIndex: 60,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 20,
      textAlign: 'center',
      fontFamily: 'var(--font-sans)'
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: "../../assets/illustrations/infinity-loop.png",
    style: {
      height: 120
    },
    alt: ""
  }), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 26,
      fontWeight: 700,
      letterSpacing: '-0.02em'
    }
  }, "Focus mode is on"), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14.5,
      color: 'var(--ink-600)',
      maxWidth: 360,
      lineHeight: 1.5
    }
  }, "Notifications are paused until 11:30 AM. Only the 4 conversations in \u201CNow\u201D are visible.")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 10
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    onClick: onClose
  }, "Exit focus mode"), /*#__PURE__*/React.createElement(Button, {
    variant: "secondary"
  }, "Manage focus")));
}
Object.assign(window, {
  CommandPalette,
  ComposeModal,
  FocusModeOverlay,
  Overlay
});
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/desktop-app/Overlays.jsx", error: String((e && e.message) || e) }); }

// ui_kits/desktop-app/SettingsAndSearch.jsx
try { (() => {
// Settings, Search results with filters, and Attachment center screens
const SETTINGS_TABS = ['Accounts', 'Privacy', 'AI', 'Appearance'];
function SettingsScreen() {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Button,
    Card,
    Badge,
    Avatar,
    Callout,
    Switch,
    SidebarNavItem
  } = NS;
  const icon = (n, s = 16) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const [tab, setTab] = React.useState('Accounts');
  const [dark, setDark] = React.useState(false);
  const [aiCloud, setAiCloud] = React.useState(false);
  const accounts = [{
    n: 'olena@nuvora.com',
    t: 'Work',
    tone: 'blue',
    c: 'var(--blue-600)'
  }, {
    n: 'olena@gmail.com',
    t: 'Personal',
    tone: 'green',
    c: 'var(--green-600)'
  }, {
    n: 'olena@wealth.com',
    t: 'Finance',
    tone: 'orange',
    c: 'var(--orange-500)'
  }];
  const rowStyle = {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    padding: '14px 0',
    borderBottom: '1px solid var(--border-subtle)'
  };
  const panels = {
    Accounts: /*#__PURE__*/React.createElement("div", null, accounts.map(a => /*#__PURE__*/React.createElement("div", {
      key: a.n,
      style: rowStyle
    }, /*#__PURE__*/React.createElement(Avatar, {
      initial: a.n[0].toUpperCase(),
      color: a.c,
      size: 34
    }), /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        display: 'block',
        fontSize: 14,
        fontWeight: 600
      }
    }, a.n), /*#__PURE__*/React.createElement("span", {
      style: {
        display: 'block',
        fontSize: 12.5,
        color: 'var(--ink-500)'
      }
    }, "IMAP \xB7 synced 2 min ago")), /*#__PURE__*/React.createElement(Badge, {
      tone: a.tone
    }, a.t), /*#__PURE__*/React.createElement(Button, {
      variant: "ghost",
      size: "sm"
    }, "Manage"))), /*#__PURE__*/React.createElement("div", {
      style: {
        marginTop: 16
      }
    }, /*#__PURE__*/React.createElement(Button, {
      variant: "secondary",
      size: "sm",
      icon: icon('plus', 15)
    }, "Add account"))),
    Privacy: /*#__PURE__*/React.createElement("div", {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }
    }, /*#__PURE__*/React.createElement(Callout, {
      tone: "privacy",
      icon: icon('lock', 18),
      title: "Your data stays on your device",
      description: "End-to-end encrypted credentials. Local index. We don't collect, track, or sell your data.",
      action: "Read the privacy note"
    }), ['Local-first storage', 'Encrypted credentials', 'No analytics or telemetry', 'Open source core'].map(t => /*#__PURE__*/React.createElement("div", {
      key: t,
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14
      }
    }, t), /*#__PURE__*/React.createElement("span", {
      style: {
        color: 'var(--green-600)',
        fontSize: 13,
        fontWeight: 600
      }
    }, "On")))),
    AI: /*#__PURE__*/React.createElement("div", {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }
    }, /*#__PURE__*/React.createElement(Callout, {
      tone: "ai",
      icon: icon('sparkles', 18),
      title: "AI drafts run on-device by default",
      description: "Cloud assistance is off. Turn it on only if you want longer summaries and thread reasoning."
    }), /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1
      }
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        display: 'block',
        fontSize: 14,
        fontWeight: 600
      }
    }, "Allow cloud AI"), /*#__PURE__*/React.createElement("span", {
      style: {
        display: 'block',
        fontSize: 12.5,
        color: 'var(--ink-500)'
      }
    }, "Sends the selected thread to Nuvora's AI proxy.")), /*#__PURE__*/React.createElement(Switch, {
      checked: aiCloud,
      onChange: setAiCloud
    })), /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14
      }
    }, "Default tone"), /*#__PURE__*/React.createElement(Badge, {
      tone: "violet"
    }, "Friendly")), /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14
      }
    }, "Free daily allowance"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 13,
        color: 'var(--ink-500)'
      }
    }, "34 of 50 drafts left"))),
    Appearance: /*#__PURE__*/React.createElement("div", {
      style: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12
      }
    }, /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14,
        fontWeight: 600
      }
    }, "Dark theme"), /*#__PURE__*/React.createElement(Switch, {
      checked: dark,
      onChange: setDark
    })), /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14
      }
    }, "Message density"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 13,
        color: 'var(--ink-500)'
      }
    }, "Comfortable")), /*#__PURE__*/React.createElement("div", {
      style: rowStyle
    }, /*#__PURE__*/React.createElement("span", {
      style: {
        flex: 1,
        fontSize: 14
      }
    }, "Reading pane"), /*#__PURE__*/React.createElement("span", {
      style: {
        fontSize: 13,
        color: 'var(--ink-500)'
      }
    }, "Right")), dark && /*#__PURE__*/React.createElement("div", {
      style: {
        fontSize: 12.5,
        color: 'var(--orange-600)'
      }
    }, "Note: no dark-theme mockup exists in the source concept \u2014 dark tokens are not defined yet."))
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      display: 'flex',
      minWidth: 0,
      background: '#fff'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 200,
      borderRight: '1px solid var(--border-subtle)',
      padding: 12,
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11,
      fontWeight: 700,
      color: 'var(--ink-500)',
      textTransform: 'uppercase',
      letterSpacing: '0.03em',
      padding: '4px 10px'
    }
  }, "Settings"), SETTINGS_TABS.map(t => /*#__PURE__*/React.createElement(SidebarNavItem, {
    key: t,
    label: t,
    active: tab === t,
    onClick: () => setTab(t)
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      padding: '24px 28px',
      overflowY: 'auto',
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 20,
      fontWeight: 700,
      marginBottom: 16
    }
  }, tab), panels[tab]));
}
const SEARCH_FILTERS = ['All', 'Has attachment', 'Unread', 'From people', 'Last 7 days'];
const SEARCH_HITS = [{
  sender: 'Stripe',
  subject: 'Invoice for April',
  snippet: 'Your invoice for April is ready to download.',
  time: '10:24 AM',
  file: 'invoice_2024-04.pdf'
}, {
  sender: 'Anna',
  subject: 'Meeting notes',
  snippet: 'Here are the notes from today\u2019s call, plus the deck.',
  time: 'Yesterday',
  file: 'q2_deck.pdf'
}, {
  sender: 'Olena',
  subject: 'Design review',
  snippet: 'Sharing the latest mockups for the dashboard.',
  time: 'May 19',
  file: 'dashboard_v2.pdf'
}];
function SearchResults() {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Input,
    Badge,
    AttachmentChip,
    Card
  } = NS;
  const icon = (n, s = 16) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const [filter, setFilter] = React.useState('All');
  return /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      padding: '20px 24px',
      overflowY: 'auto',
      minWidth: 0,
      background: '#fff'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 520,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement(Input, {
    icon: icon('search'),
    kbd: "\u2318K",
    value: "invoice",
    onChange: () => {}
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 8,
      marginBottom: 8,
      flexWrap: 'wrap'
    }
  }, SEARCH_FILTERS.map(f => /*#__PURE__*/React.createElement("span", {
    key: f,
    onClick: () => setFilter(f),
    style: {
      fontSize: 12.5,
      fontWeight: 600,
      padding: '6px 12px',
      borderRadius: 'var(--radius-pill)',
      cursor: 'pointer',
      background: filter === f ? 'var(--blue-600)' : 'var(--surface-sunken)',
      color: filter === f ? '#fff' : 'var(--ink-700)'
    }
  }, f))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: 'var(--ink-500)',
      marginBottom: 14
    }
  }, "3 results \xB7 searched locally on this device"), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }
  }, SEARCH_HITS.map(h => /*#__PURE__*/React.createElement(Card, {
    key: h.subject,
    padding: "14px 16px"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      marginBottom: 4
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 14,
      fontWeight: 600
    }
  }, h.sender), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, h.time)), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13.5,
      fontWeight: 500,
      marginBottom: 4
    }
  }, h.subject), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: 'var(--ink-500)',
      marginBottom: 10
    }
  }, h.snippet), /*#__PURE__*/React.createElement(AttachmentChip, {
    name: h.file,
    size: "245 KB",
    kind: "pdf"
  })))));
}
Object.assign(window, {
  SettingsScreen,
  SearchResults
});
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/desktop-app/SettingsAndSearch.jsx", error: String((e && e.message) || e) }); }

// ui_kits/mobile-app/MobileApp.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const {
  Button,
  Badge,
  Avatar,
  SmartLaneTile,
  MailListItem,
  AIReplyCard,
  Callout
} = window.NuvoraDesignSystem_b6ffad;
const ic = (name, size = 18) => /*#__PURE__*/React.createElement("img", {
  src: `https://unpkg.com/lucide-static@latest/icons/${name}.svg`,
  width: size,
  height: size,
  style: {
    display: 'block'
  },
  alt: ""
});
const MAIL = [{
  id: 1,
  avatarInitial: 'B',
  avatarColor: 'var(--ink-700)',
  sender: 'Bank',
  subject: 'Payment confirmed',
  preview: 'Your transfer to Acme Co. was...',
  time: '10:24',
  unread: true,
  badgeTone: 'orange',
  badgeLabel: 'Finance'
}, {
  id: 2,
  avatarInitial: 'O',
  avatarColor: 'var(--green-600)',
  sender: 'Olena',
  subject: 'Design review',
  preview: 'Can we align on the dashboard v2?',
  time: '10:15',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work'
}, {
  id: 3,
  avatarInitial: 'G',
  avatarColor: 'var(--ink-700)',
  sender: 'GitHub',
  subject: 'Build passed',
  preview: 'All checks have passed successful...',
  time: '09:42',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work'
}, {
  id: 4,
  avatarInitial: 'A',
  avatarColor: 'var(--orange-500)',
  sender: 'Anna',
  subject: 'Meeting notes',
  preview: "Here's the notes from today's...",
  time: '08:30',
  unread: false,
  badgeTone: 'blue',
  badgeLabel: 'Work'
}];
const LANES = [{
  icon: 'inbox',
  label: 'All mail',
  count: 42,
  tone: 'blue'
}, {
  icon: 'corner-up-left',
  label: 'Needs reply',
  count: 7,
  tone: 'green'
}, {
  icon: 'paperclip',
  label: 'Attachments',
  count: 4,
  tone: 'orange'
}, {
  icon: 'bell',
  label: 'Newsletters',
  count: 18,
  tone: 'violet'
}];
const ALL_LANES = [{
  icon: 'corner-up-left',
  label: 'Needs reply',
  count: 7
}, {
  icon: 'paperclip',
  label: 'Attachments',
  count: 4
}, {
  icon: 'flag',
  label: 'High priority',
  count: 3
}, {
  icon: 'file-text',
  label: 'Documents',
  count: 5
}, {
  icon: 'bell',
  label: 'Newsletters',
  count: 18
}];
function StatusBar() {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      padding: '10px 20px 4px',
      fontSize: 13,
      fontWeight: 600
    }
  }, /*#__PURE__*/React.createElement("span", null, "9:41"), /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'flex',
      gap: 5
    }
  }, ic('signal', 14), ic('wifi', 14), ic('battery-full', 16)));
}
function TabBar({
  tab,
  setTab
}) {
  const tabs = [{
    id: 'inbox',
    icon: 'inbox',
    label: 'Inbox'
  }, {
    id: 'calendar',
    icon: 'calendar',
    label: 'Calendar'
  }, {
    id: 'ai',
    icon: 'sparkles',
    label: 'AI drafts'
  }, {
    id: 'settings',
    icon: 'settings',
    label: 'Settings'
  }];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      borderTop: '1px solid var(--border-subtle)',
      padding: '8px 0'
    }
  }, tabs.map(t => /*#__PURE__*/React.createElement("div", {
    key: t.id,
    onClick: () => setTab(t.id),
    style: {
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap: 3,
      color: tab === t.id ? 'var(--blue-600)' : 'var(--ink-500)',
      fontSize: 11,
      fontWeight: 600,
      cursor: 'pointer'
    }
  }, ic(t.icon, 20), t.label)));
}
function InboxScreen({
  onOpenLanes,
  onOpenSearch,
  onCompose,
  onOpenMail
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      height: '100%'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '6px 16px 10px'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 6,
      fontSize: 18,
      fontWeight: 700
    }
  }, "Inbox ", ic('chevron-down', 14)), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 10,
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onOpenSearch,
    style: {
      cursor: 'pointer'
    }
  }, ic('search', 20)), /*#__PURE__*/React.createElement("span", {
    onClick: onCompose,
    style: {
      width: 32,
      height: 32,
      borderRadius: 8,
      background: 'var(--blue-600)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      cursor: 'pointer'
    }
  }, ic('pencil', 15)))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px 12px'
    }
  }, /*#__PURE__*/React.createElement(Callout, {
    tone: "info",
    icon: ic('calendar', 16),
    title: "Up next",
    description: "Client call \xB7 14:30 \u2014 In 48 min"
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px 4px',
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'baseline'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 13,
      fontWeight: 700
    }
  }, "Smart lanes"), /*#__PURE__*/React.createElement("span", {
    onClick: onOpenLanes,
    style: {
      fontSize: 12.5,
      color: 'var(--blue-600)',
      fontWeight: 600,
      cursor: 'pointer'
    }
  }, "Edit")), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px 12px',
      display: 'flex',
      gap: 8,
      overflowX: 'auto'
    }
  }, LANES.map(l => /*#__PURE__*/React.createElement(SmartLaneTile, {
    key: l.label,
    icon: ic(l.icon, 15),
    label: l.label,
    count: l.count,
    tone: l.tone
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      overflowY: 'auto',
      padding: '0 10px'
    }
  }, MAIL.map(m => /*#__PURE__*/React.createElement("div", {
    key: m.id,
    onClick: () => onOpenMail && onOpenMail(m.id)
  }, /*#__PURE__*/React.createElement(MailListItem, _extends({}, m, {
    badge: /*#__PURE__*/React.createElement(Badge, {
      tone: m.badgeTone
    }, m.badgeLabel)
  }))))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px 12px'
    }
  }, /*#__PURE__*/React.createElement(AIReplyCard, {
    tone: "Friendly",
    draft: "Thanks, Olena!\nThe layout looks great — I especially like the new metrics block."
  })));
}
function LanesScreen({
  onBack
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '6px 16px 14px'
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onBack,
    style: {
      cursor: 'pointer'
    }
  }, ic('chevron-left', 20)), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 16,
      fontWeight: 700
    }
  }, "Smart lanes"), /*#__PURE__*/React.createElement("span", {
    style: {
      marginLeft: 'auto',
      fontSize: 13,
      color: 'var(--blue-600)',
      fontWeight: 600
    }
  }, "Edit")), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px',
      display: 'flex',
      flexDirection: 'column',
      gap: 2
    }
  }, ALL_LANES.map(l => /*#__PURE__*/React.createElement("div", {
    key: l.label,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 12,
      padding: '12px 4px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, ic(l.icon, 18), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      fontSize: 14.5,
      fontWeight: 500
    }
  }, l.label), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 13,
      color: 'var(--ink-500)'
    }
  }, l.count, " conversations"), ic('chevron-right', 16)))));
}
function AIScreen() {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 14,
      height: '100%'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 18,
      fontWeight: 700
    }
  }, "AI quick reply"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      color: 'var(--ink-600)'
    }
  }, "Olena \u2014 Design review", /*#__PURE__*/React.createElement("br", null), "Can we align on the dashboard v2?"), /*#__PURE__*/React.createElement(AIReplyCard, {
    tone: "Friendly",
    draft: "Thanks, Olena!\nThe layout looks great — I especially like the new metrics block.\nA couple of questions below."
  }), /*#__PURE__*/React.createElement(Callout, {
    tone: "privacy",
    icon: ic('lock', 16),
    title: "Drafts are private",
    description: "AI drafts are generated on-device and never leave your phone."
  }));
}
function PrivacyScreen({
  onBack
}) {
  const items = ['Your data stays on your device.', 'End-to-end encrypted.', "We don't collect, track, or sell your data."];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column',
      padding: '6px 16px'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      marginBottom: 24
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onBack,
    style: {
      cursor: 'pointer'
    }
  }, ic('chevron-left', 20))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      textAlign: 'center',
      gap: 8,
      marginBottom: 24
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 64,
      height: 64,
      borderRadius: '50%',
      background: 'var(--blue-50)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center'
    }
  }, ic('lock', 30)), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 19,
      fontWeight: 700
    }
  }, "Privacy first", /*#__PURE__*/React.createElement("br", null), "by design")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 10
    }
  }, items.map(i => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-md)',
      padding: '12px 14px',
      fontSize: 13.5
    }
  }, ic('check', 16), i))));
}
function SettingsScreen({
  onOpenPrivacy
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 14,
      height: '100%'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10
    }
  }, /*#__PURE__*/React.createElement(Avatar, {
    initial: "O",
    color: "var(--blue-600)",
    size: 44
  }), /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 700,
      fontSize: 15
    }
  }, "Olena"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, "olena@nuvora.com"))), /*#__PURE__*/React.createElement(Callout, {
    tone: "privacy",
    icon: ic('shield-check', 18),
    title: "Privacy first by design",
    description: "Your data stays on your device. We don't collect, track, or sell your information."
  }), /*#__PURE__*/React.createElement("span", {
    onClick: onOpenPrivacy,
    style: {
      fontSize: 13,
      fontWeight: 600,
      color: 'var(--blue-600)',
      cursor: 'pointer'
    }
  }, "Learn more \u2192"), /*#__PURE__*/React.createElement(Button, {
    variant: "secondary"
  }, "Manage accounts"));
}
function CalendarScreen() {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
      height: '100%'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 18,
      fontWeight: 700
    }
  }, "Today, May 20"), ['Project sync · 08:00', 'Design review · 10:30', 'Client call · 14:00'].map(e => /*#__PURE__*/React.createElement("div", {
    key: e,
    style: {
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-md)',
      padding: '10px 12px',
      fontSize: 13.5
    }
  }, e)));
}
function ReaderScreen({
  mail,
  onBack,
  onReply
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '6px 16px 12px'
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onBack,
    style: {
      cursor: 'pointer'
    }
  }, ic('chevron-left', 20)), /*#__PURE__*/React.createElement("span", {
    style: {
      marginLeft: 'auto',
      display: 'flex',
      gap: 14
    }
  }, ic('archive', 18), ic('alarm-clock', 18), ic('trash-2', 18))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      overflowY: 'auto',
      padding: '0 16px'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 18,
      fontWeight: 700,
      marginBottom: 6
    }
  }, mail.subject), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      marginBottom: 14
    }
  }, /*#__PURE__*/React.createElement(Avatar, {
    initial: mail.avatarInitial,
    color: mail.avatarColor,
    size: 34
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 13.5,
      fontWeight: 600
    }
  }, mail.sender), /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'block',
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, "to me \xB7 ", mail.time)), /*#__PURE__*/React.createElement(Badge, {
    tone: mail.badgeTone
  }, mail.badgeLabel)), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 14,
      color: 'var(--ink-800)',
      lineHeight: 1.6
    }
  }, mail.preview, " Sharing the latest details below \u2014 let me know your thoughts when you get a moment.")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 8,
      padding: '12px 16px',
      borderTop: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    size: "sm",
    onClick: onReply,
    icon: ic('sparkles', 14)
  }, "Reply with AI"), /*#__PURE__*/React.createElement(Button, {
    variant: "secondary",
    size: "sm"
  }, "Reply")));
}
function ComposeScreen({
  onBack
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '6px 16px 12px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onBack,
    style: {
      cursor: 'pointer'
    }
  }, ic('chevron-left', 20)), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 16,
      fontWeight: 700
    }
  }, "New message"), /*#__PURE__*/React.createElement("span", {
    style: {
      marginLeft: 'auto'
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    size: "sm"
  }, "Send"))), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '12px 16px',
      borderBottom: '1px solid var(--border-subtle)',
      fontSize: 13.5,
      display: 'flex',
      gap: 8
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: 'var(--ink-500)'
    }
  }, "To"), /*#__PURE__*/React.createElement("span", null, "olena@nuvora.com")), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '12px 16px',
      borderBottom: '1px solid var(--border-subtle)',
      fontSize: 13.5,
      display: 'flex',
      gap: 8
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: 'var(--ink-500)'
    }
  }, "Subject"), /*#__PURE__*/React.createElement("span", null, "Re: Design review")), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '14px 16px',
      fontSize: 14,
      color: 'var(--ink-800)',
      lineHeight: 1.6,
      flex: 1
    }
  }, "Hi Olena,", /*#__PURE__*/React.createElement("br", null), /*#__PURE__*/React.createElement("br", null), "Thanks for sharing the mockups \u2014"), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '0 16px 12px'
    }
  }, /*#__PURE__*/React.createElement(Callout, {
    tone: "ai",
    icon: ic('sparkles', 16),
    title: "Draft with AI",
    description: "Generate a reply in your usual tone, on-device."
  })));
}
function SearchScreen({
  onBack
}) {
  const filters = ['All', 'Attachments', 'Unread', 'Last 7 days'];
  const [f, setF] = React.useState('All');
  return /*#__PURE__*/React.createElement("div", {
    style: {
      height: '100%',
      display: 'flex',
      flexDirection: 'column'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      padding: '6px 16px 12px'
    }
  }, /*#__PURE__*/React.createElement("span", {
    onClick: onBack,
    style: {
      cursor: 'pointer'
    }
  }, ic('chevron-left', 20)), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      background: 'var(--surface-sunken)',
      borderRadius: 'var(--radius-md)',
      padding: '8px 12px',
      fontSize: 13.5,
      color: 'var(--ink-700)',
      display: 'flex',
      gap: 8
    }
  }, ic('search', 16), " invoice")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 8,
      padding: '0 16px 10px',
      overflowX: 'auto'
    }
  }, filters.map(x => /*#__PURE__*/React.createElement("span", {
    key: x,
    onClick: () => setF(x),
    style: {
      fontSize: 12.5,
      fontWeight: 600,
      padding: '6px 12px',
      borderRadius: 'var(--radius-pill)',
      whiteSpace: 'nowrap',
      background: f === x ? 'var(--blue-600)' : 'var(--surface-sunken)',
      color: f === x ? '#fff' : 'var(--ink-700)'
    }
  }, x))), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)',
      padding: '0 16px 8px'
    }
  }, "Searched locally on this device"), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      overflowY: 'auto',
      padding: '0 10px'
    }
  }, MAIL.slice(0, 2).map(x => /*#__PURE__*/React.createElement(MailListItem, _extends({
    key: x.id
  }, x, {
    badge: /*#__PURE__*/React.createElement(Badge, {
      tone: x.badgeTone
    }, x.badgeLabel)
  })))));
}
function MobileApp() {
  const [tab, setTab] = React.useState('inbox');
  const [overlay, setOverlay] = React.useState(null);
  const [openMail, setOpenMail] = React.useState(1);
  const screens = {
    inbox: /*#__PURE__*/React.createElement(InboxScreen, {
      onOpenLanes: () => setOverlay('lanes'),
      onOpenSearch: () => setOverlay('search'),
      onCompose: () => setOverlay('compose'),
      onOpenMail: id => {
        setOpenMail(id);
        setOverlay('reader');
      }
    }),
    ai: /*#__PURE__*/React.createElement(AIScreen, null),
    settings: /*#__PURE__*/React.createElement(SettingsScreen, {
      onOpenPrivacy: () => setOverlay('privacy')
    }),
    calendar: /*#__PURE__*/React.createElement(CalendarScreen, null)
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      width: 375,
      height: 720,
      margin: '20px auto',
      borderRadius: 36,
      border: '8px solid var(--ink-900)',
      overflow: 'hidden',
      background: '#fff',
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-900)',
      display: 'flex',
      flexDirection: 'column',
      boxShadow: 'var(--shadow-lg)'
    }
  }, /*#__PURE__*/React.createElement(StatusBar, null), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minHeight: 0
    }
  }, overlay === 'lanes' ? /*#__PURE__*/React.createElement(LanesScreen, {
    onBack: () => setOverlay(null)
  }) : overlay === 'privacy' ? /*#__PURE__*/React.createElement(PrivacyScreen, {
    onBack: () => setOverlay(null)
  }) : overlay === 'reader' ? /*#__PURE__*/React.createElement(ReaderScreen, {
    mail: MAIL.find(x => x.id === openMail),
    onBack: () => setOverlay(null),
    onReply: () => {
      setOverlay(null);
      setTab('ai');
    }
  }) : overlay === 'compose' ? /*#__PURE__*/React.createElement(ComposeScreen, {
    onBack: () => setOverlay(null)
  }) : overlay === 'search' ? /*#__PURE__*/React.createElement(SearchScreen, {
    onBack: () => setOverlay(null)
  }) : screens[tab]), !overlay && /*#__PURE__*/React.createElement(TabBar, {
    tab: tab,
    setTab: setTab
  }));
}
window.MobileApp = MobileApp;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/mobile-app/MobileApp.jsx", error: String((e && e.message) || e) }); }

// ui_kits/website/Pages.jsx
try { (() => {
// Privacy and Roadmap pages for the marketing site
function PrivacyPage() {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Card,
    Callout,
    Button
  } = NS;
  const icon = (n, s = 20) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  const pillars = [{
    i: 'hard-drive',
    t: 'Local-first',
    d: 'Your mail is indexed and stored on your device. Nuvora works fully offline.'
  }, {
    i: 'code',
    t: 'Open source core',
    d: 'Transparent code. Community driven. Audit what runs on your machine.'
  }, {
    i: 'eye-off',
    t: 'No tracking',
    d: "We don't collect analytics or telemetry. We don't sell anything to anyone."
  }, {
    i: 'sliders-horizontal',
    t: 'Full control',
    d: 'You decide what stays local and what, if anything, syncs.'
  }];
  return /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '56px 48px'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 720,
      marginBottom: 40
    }
  }, /*#__PURE__*/React.createElement("h1", {
    style: {
      fontSize: 44,
      fontWeight: 700,
      letterSpacing: '-0.02em',
      lineHeight: 1.1,
      margin: '0 0 16px'
    }
  }, "Your inbox is personal."), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 18,
      color: 'var(--ink-600)',
      lineHeight: 1.5,
      margin: 0
    }
  }, "Nuvora is designed to keep it that way. Local-first architecture, encrypted credentials, and no paywall on the basics.")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(4,1fr)',
      gap: 16,
      marginBottom: 32
    }
  }, pillars.map(p => /*#__PURE__*/React.createElement(Card, {
    key: p.t
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 38,
      height: 38,
      borderRadius: 10,
      background: 'var(--green-50)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12
    }
  }, icon(p.i, 18)), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 15,
      fontWeight: 600,
      marginBottom: 6
    }
  }, p.t), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      color: 'var(--ink-600)',
      lineHeight: 1.5
    }
  }, p.d)))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: '1.2fr 1fr',
      gap: 16,
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement(Card, {
    tint: "var(--green-50)"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 20,
      fontWeight: 700,
      marginBottom: 12
    }
  }, "Your privacy is built in."), ['End-to-end encrypted', 'No tracking or analytics', 'Local-first by design', 'Works offline', 'Open source core'].map(t => /*#__PURE__*/React.createElement("div", {
    key: t,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      fontSize: 13.5,
      color: 'var(--ink-700)',
      padding: '4px 0'
    }
  }, icon('check', 15), t)), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 16
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary",
    size: "sm"
  }, "Read the privacy note"))), /*#__PURE__*/React.createElement("div", {
    style: {
      textAlign: 'center'
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: "../../assets/illustrations/privacy-lock.png",
    style: {
      height: 180
    },
    alt: ""
  }))));
}
const ROADMAP = [{
  phase: 'MVP 1 — Desktop client',
  status: 'Shipping',
  tone: 'var(--green-600)',
  items: ['IMAP/SMTP accounts', 'Unified inbox', 'Smart lanes MVP', 'Local search', 'Offline cache', 'Light/dark theme']
}, {
  phase: 'MVP 2 — Productivity layer',
  status: 'In progress',
  tone: 'var(--blue-600)',
  items: ['Calendar integration', 'Tasks & snooze', 'Command palette', 'Newsletter grouping', 'Attachment center', 'Local rules']
}, {
  phase: 'MVP 3 — AI layer',
  status: 'Next',
  tone: 'var(--violet-600)',
  items: ['AI draft reply', 'Thread summaries', 'Tone adjustment', 'Extract tasks from email', 'Local-first AI where possible']
}, {
  phase: 'MVP 4 — Mobile companion',
  status: 'Planned',
  tone: 'var(--ink-500)',
  items: ['Read inbox', 'Smart lanes', 'Quick reply & AI drafts', 'Calendar overview', 'Desktop sync']
}];
function RoadmapPage() {
  const NS = window.NuvoraDesignSystem_b6ffad;
  const {
    Card
  } = NS;
  const icon = (n, s = 15) => /*#__PURE__*/React.createElement("img", {
    src: `https://unpkg.com/lucide-static@latest/icons/${n}.svg`,
    width: s,
    height: s,
    alt: ""
  });
  return /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '56px 48px'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      maxWidth: 720,
      marginBottom: 36
    }
  }, /*#__PURE__*/React.createElement("h1", {
    style: {
      fontSize: 44,
      fontWeight: 700,
      letterSpacing: '-0.02em',
      lineHeight: 1.1,
      margin: '0 0 16px'
    }
  }, "What we're building."), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 18,
      color: 'var(--ink-600)',
      lineHeight: 1.5,
      margin: 0
    }
  }, "Nuvora ships in layers. Everything below the AI line is free core, forever.")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(4,1fr)',
      gap: 16
    }
  }, ROADMAP.map(r => /*#__PURE__*/React.createElement(Card, {
    key: r.phase,
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 12
    }
  }, /*#__PURE__*/React.createElement("div", null, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 11.5,
      fontWeight: 700,
      color: r.tone,
      textTransform: 'uppercase',
      letterSpacing: '0.04em',
      marginBottom: 6
    }
  }, r.status), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 15,
      fontWeight: 600,
      lineHeight: 1.3
    }
  }, r.phase)), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 7
    }
  }, r.items.map(i => /*#__PURE__*/React.createElement("div", {
    key: i,
    style: {
      display: 'flex',
      gap: 8,
      alignItems: 'flex-start',
      fontSize: 12.5,
      color: 'var(--ink-600)',
      lineHeight: 1.4
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      marginTop: 1,
      flexShrink: 0
    }
  }, icon('check', 14)), i)))))), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 24,
      fontSize: 13,
      color: 'var(--ink-500)'
    }
  }, "Calendar and the mobile companion are drawn, not built \u2014 see the concept notes."));
}
Object.assign(window, {
  PrivacyPage,
  RoadmapPage
});
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/website/Pages.jsx", error: String((e && e.message) || e) }); }

// ui_kits/website/WebsiteLanding.jsx
try { (() => {
const {
  Button,
  Card,
  Badge,
  Callout
} = window.NuvoraDesignSystem_b6ffad;
const ic = (name, size = 20) => /*#__PURE__*/React.createElement("img", {
  src: `https://unpkg.com/lucide-static@latest/icons/${name}.svg`,
  width: size,
  height: size,
  style: {
    display: 'block'
  },
  alt: ""
});
function Header({
  page,
  setPage
}) {
  const NAV = ['Features', 'Privacy', 'Desktop', 'Roadmap', 'Help'];
  return /*#__PURE__*/React.createElement("header", {
    style: {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '18px 48px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    onClick: () => setPage('home'),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      cursor: 'pointer'
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: "../../assets/logo-mark.svg",
    width: 30
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 19,
      fontWeight: 700,
      letterSpacing: '-0.02em',
      color: 'var(--ink-900)'
    }
  }, "Nuvora")), /*#__PURE__*/React.createElement("nav", {
    style: {
      display: 'flex',
      gap: 28,
      fontSize: 14,
      fontWeight: 500
    }
  }, NAV.map(n => /*#__PURE__*/React.createElement("span", {
    key: n,
    onClick: () => setPage(n === 'Privacy' ? 'privacy' : n === 'Roadmap' ? 'roadmap' : 'home'),
    style: {
      cursor: 'pointer',
      color: page === 'privacy' && n === 'Privacy' || page === 'roadmap' && n === 'Roadmap' ? 'var(--blue-600)' : 'var(--ink-700)',
      fontWeight: page === 'privacy' && n === 'Privacy' || page === 'roadmap' && n === 'Roadmap' ? 600 : 500
    }
  }, n))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 16
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      fontSize: 14,
      fontWeight: 500,
      color: 'var(--ink-700)',
      cursor: 'pointer'
    }
  }, "Sign in"), /*#__PURE__*/React.createElement(Button, {
    variant: "dark",
    size: "sm"
  }, "Download free")));
}
function Hero() {
  return /*#__PURE__*/React.createElement("section", {
    style: {
      padding: '64px 48px',
      display: 'flex',
      gap: 48,
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: '0 0 420px'
    }
  }, /*#__PURE__*/React.createElement(Badge, {
    tone: "green"
  }, "Early access"), /*#__PURE__*/React.createElement("h1", {
    style: {
      fontSize: 48,
      fontWeight: 700,
      letterSpacing: '-0.02em',
      lineHeight: 1.1,
      margin: '16px 0'
    }
  }, "Email without noise."), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 17,
      color: 'var(--ink-600)',
      lineHeight: 1.5
    }
  }, "All your accounts, calendar, and replies in one calm workspace."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 12,
      margin: '24px 0'
    }
  }, /*#__PURE__*/React.createElement(Button, {
    variant: "primary"
  }, "Get early access \u2014 it's free"), /*#__PURE__*/React.createElement(Button, {
    variant: "secondary"
  }, "View roadmap")), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 18,
      fontSize: 13,
      color: 'var(--ink-600)'
    }
  }, ['No ads', 'No tracking', 'Works offline', 'Yours forever'].map(t => /*#__PURE__*/React.createElement("span", {
    key: t,
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 5
    }
  }, ic('check-circle', 15), t)))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement(Card, {
    elevated: true,
    style: {
      padding: 0,
      overflow: 'hidden'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 6,
      padding: '10px 14px',
      borderBottom: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 10,
      height: 10,
      borderRadius: '50%',
      background: '#ff5f57'
    }
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      width: 10,
      height: 10,
      borderRadius: '50%',
      background: '#febc2e'
    }
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      width: 10,
      height: 10,
      borderRadius: '50%',
      background: '#28c840'
    }
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: '16px',
      fontSize: 13,
      color: 'var(--ink-500)'
    }
  }, "\u2318K \xA0 Search mail, contacts, commands..."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      borderTop: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: '0 0 130px',
      padding: 12,
      fontSize: 12.5,
      color: 'var(--ink-600)',
      borderRight: '1px solid var(--border-subtle)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontWeight: 600,
      color: 'var(--ink-900)',
      marginBottom: 6
    }
  }, "All accounts"), /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 6
    }
  }, "Work"), /*#__PURE__*/React.createElement("div", {
    style: {
      marginBottom: 6
    }
  }, "Personal"), /*#__PURE__*/React.createElement("div", null, "Finance")), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      padding: 12
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 13,
      fontWeight: 600
    }
  }, "Design review"), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12,
      color: 'var(--ink-500)'
    }
  }, "Sharing the latest mockups for the dashboard."))))));
}
const FEATURES = [{
  icon: 'users',
  title: 'Multi-account inbox',
  desc: 'Bring all your accounts together, zero juggling.'
}, {
  icon: 'shield-check',
  title: 'Privacy-first',
  desc: 'No tracking. No ads. Your data stays on your device.'
}, {
  icon: 'calendar',
  title: 'Calendar',
  desc: 'Events, tasks, and meetings in one view.'
}, {
  icon: 'sparkles',
  title: 'AI drafts',
  desc: 'Private AI that works locally — not in the cloud.'
}, {
  icon: 'search',
  title: 'Local search',
  desc: 'Find anything instantly, on-device.'
}];
function Features() {
  return /*#__PURE__*/React.createElement("section", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(5,1fr)',
      gap: 16,
      padding: '0 48px 48px'
    }
  }, FEATURES.map(f => /*#__PURE__*/React.createElement(Card, {
    key: f.title
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 36,
      height: 36,
      borderRadius: 10,
      background: 'var(--blue-50)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12
    }
  }, ic(f.icon, 18)), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 14.5,
      fontWeight: 600,
      marginBottom: 4
    }
  }, f.title), /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 12.5,
      color: 'var(--ink-600)',
      lineHeight: 1.4
    }
  }, f.desc))));
}
function FreeCorePrivacy() {
  return /*#__PURE__*/React.createElement("section", {
    style: {
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gap: 16,
      padding: '0 48px 48px'
    }
  }, /*#__PURE__*/React.createElement(Card, {
    tint: "var(--green-50)",
    style: {
      display: 'flex',
      gap: 20,
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 20,
      fontWeight: 700,
      marginBottom: 8
    }
  }, "Free core, no paywall on the basics."), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 13,
      color: 'var(--ink-600)',
      lineHeight: 1.5
    }
  }, "Nuvora is and always will be free for the core experience.")), /*#__PURE__*/React.createElement("img", {
    src: "../../assets/illustrations/infinity-loop.png",
    style: {
      height: 90
    }
  })), /*#__PURE__*/React.createElement(Card, {
    tint: "var(--blue-50)",
    style: {
      display: 'flex',
      gap: 20,
      alignItems: 'center'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      fontSize: 20,
      fontWeight: 700,
      marginBottom: 8
    }
  }, "Privacy and control by design."), /*#__PURE__*/React.createElement("p", {
    style: {
      fontSize: 13,
      color: 'var(--ink-600)',
      lineHeight: 1.5
    }
  }, "Local-first architecture and transparent design.")), /*#__PURE__*/React.createElement("img", {
    src: "../../assets/illustrations/privacy-lock.png",
    style: {
      height: 90
    }
  })));
}
function Footer() {
  return /*#__PURE__*/React.createElement("footer", {
    style: {
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
      padding: '24px 48px',
      borderTop: '1px solid var(--border-subtle)',
      fontSize: 13,
      color: 'var(--ink-500)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 8
    }
  }, /*#__PURE__*/React.createElement("img", {
    src: "../../assets/logo-mark.svg",
    width: 20
  }), " Nuvora"), /*#__PURE__*/React.createElement("div", null, "Built for focus. Designed for privacy. Yours to keep."), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 20
    }
  }, /*#__PURE__*/React.createElement("span", null, "About"), /*#__PURE__*/React.createElement("span", null, "Blog"), /*#__PURE__*/React.createElement("span", null, "GitHub"), /*#__PURE__*/React.createElement("span", null, "Privacy")));
}
function WebsiteLanding() {
  const [page, setPage] = React.useState('home');
  return /*#__PURE__*/React.createElement("div", {
    style: {
      fontFamily: 'var(--font-sans)',
      color: 'var(--ink-900)',
      background: 'var(--surface-bg)'
    }
  }, /*#__PURE__*/React.createElement(Header, {
    page: page,
    setPage: setPage
  }), page === 'home' && /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(Hero, null), /*#__PURE__*/React.createElement(Features, null), /*#__PURE__*/React.createElement(FreeCorePrivacy, null)), page === 'privacy' && /*#__PURE__*/React.createElement(window.PrivacyPage, null), page === 'roadmap' && /*#__PURE__*/React.createElement(window.RoadmapPage, null), /*#__PURE__*/React.createElement(Footer, null));
}
window.WebsiteLanding = WebsiteLanding;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/website/WebsiteLanding.jsx", error: String((e && e.message) || e) }); }

__ds_ns.Avatar = __ds_scope.Avatar;

__ds_ns.Badge = __ds_scope.Badge;

__ds_ns.Button = __ds_scope.Button;

__ds_ns.Card = __ds_scope.Card;

__ds_ns.IconButton = __ds_scope.IconButton;

__ds_ns.Checkbox = __ds_scope.Checkbox;

__ds_ns.Input = __ds_scope.Input;

__ds_ns.Switch = __ds_scope.Switch;

__ds_ns.AIReplyCard = __ds_scope.AIReplyCard;

__ds_ns.Callout = __ds_scope.Callout;

__ds_ns.MailListItem = __ds_scope.MailListItem;

__ds_ns.SidebarNavItem = __ds_scope.SidebarNavItem;

__ds_ns.SmartLaneTile = __ds_scope.SmartLaneTile;

__ds_ns.AttachmentChip = __ds_scope.AttachmentChip;

__ds_ns.CalendarEventItem = __ds_scope.CalendarEventItem;

__ds_ns.TaskItem = __ds_scope.TaskItem;

})();
