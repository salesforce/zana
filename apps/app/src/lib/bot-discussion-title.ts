export function botDiscussionTitle(text: string) {
  return text.replace(/\*\*([^*\r\n]+)\*\*/gu, '$1').replace(/\s+/gu, ' ').trim();
}

export function savedThreadTitle(title: string, owner?: string | null) {
  return owner === 'bots' && title.startsWith('**') ? botDiscussionTitle(title) : title;
}
