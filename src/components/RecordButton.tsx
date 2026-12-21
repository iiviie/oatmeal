import React, { useEffect, useState } from 'react';
import { Headphones, Square, Users } from 'lucide-react';
import { ActionMenu } from './ActionMenu';

export const ROOM_HINT = 'Everyone in the room, told apart by voice';

interface RecordButtonProps {
  recording: boolean;
  canRecordRoom: boolean;
  anchorClassName: string;
  onToggleRecord: (inPerson?: boolean) => void;
}

export const RecordButton: React.FC<RecordButtonProps> = ({
  recording,
  canRecordRoom,
  anchorClassName,
  onToggleRecord,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  // Otherwise the menu would come back by itself when the recording ends.
  useEffect(() => {
    if (recording) setMenuOpen(false);
  }, [recording]);
  const hasMenu = !recording && canRecordRoom;

  return (
    <>
      <button
        type="button"
        className="btn record-btn"
        onClick={(e) => {
          e.currentTarget.blur();
          if (hasMenu) setMenuOpen(true);
          else onToggleRecord();
        }}
        title={recording ? 'Stop recording (⌘R)' : 'Record'}
        aria-label={recording ? 'Stop recording' : 'Record'}
        aria-haspopup={hasMenu ? 'menu' : undefined}
        aria-expanded={hasMenu ? menuOpen : undefined}
      >
        {recording ? (
          <Square size={10} fill="currentColor" strokeWidth={0} />
        ) : (
          <span className="record-dot" />
        )}
        {recording ? 'Stop' : 'Record'}
      </button>

      {menuOpen && hasMenu && (
        <ActionMenu
          label="Record"
          anchorClassName={anchorClassName}
          onClose={() => setMenuOpen(false)}
          items={[
            {
              label: 'Call',
              hint: 'Your mic and the call (⌘R)',
              icon: Headphones,
              run: () => onToggleRecord(),
            },
            { label: 'In person', hint: ROOM_HINT, icon: Users, run: () => onToggleRecord(true) },
          ]}
        />
      )}
    </>
  );
};
