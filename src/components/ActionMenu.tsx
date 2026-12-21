import React from 'react';
import type { LucideIcon } from 'lucide-react';

export interface ActionMenuItem {
  label: string;
  hint?: string;
  icon: LucideIcon;
  danger?: boolean;
  run: () => void;
}

interface ActionMenuProps {
  label: string;
  items: ActionMenuItem[];
  anchorClassName?: string;
  onClose: () => void;
}

export const ActionMenu: React.FC<ActionMenuProps> = ({
  label,
  items,
  anchorClassName = 'popover-anchor',
  onClose,
}) => {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const buttons = Array.from(e.currentTarget.querySelectorAll('button'));
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      buttons[(at + step + buttons.length) % buttons.length]?.focus();
    }
  };

  return (
    <>
      <div
        className="popover-backdrop"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div className={anchorClassName}>
        <div
          className="popover"
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          onBlur={(e) => {
            // Something else took over, such as the quick switcher.
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) onClose();
          }}
        >
          {items.map((item, i) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              autoFocus={i === 0}
              className={`menu-item ${item.danger ? 'danger' : ''}`}
              title={item.hint}
              onClick={() => {
                onClose();
                item.run();
              }}
            >
              <item.icon size={15} strokeWidth={1.75} />
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
};
