export function isRoomSpeaker(speaker: string): boolean {
  return /^person-\d+$/.test(speaker);
}

export function defaultSpeakerLabel(speaker: string): string {
  if (speaker === 'you') return 'You';
  return isRoomSpeaker(speaker) ? `Person ${speaker.slice('person-'.length)}` : 'Them';
}

export function speakerLabel(speaker: string, names?: Record<string, string>): string {
  return names?.[speaker]?.trim() || defaultSpeakerLabel(speaker);
}
