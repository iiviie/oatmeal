import React from 'react';
import { Headphones, Mic, Video } from 'lucide-react';
import { MeetingSource } from '@shared/types';

interface SourceIconProps {
  source: MeetingSource;
  size?: number;
}

export const SourceIcon: React.FC<SourceIconProps> = ({ source, size = 13 }) => {
  switch (source) {
    case 'google-meet':
      return <Video size={size} strokeWidth={1.75} />;
    case 'slack-huddle':
      return <Headphones size={size} strokeWidth={1.75} />;
    case 'manual':
    default:
      return <Mic size={size} strokeWidth={1.75} />;
  }
};
