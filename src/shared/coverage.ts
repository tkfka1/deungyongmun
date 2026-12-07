export interface Coverage {
  requirement: string;
  status: 'edited' | 'cited' | 'partial' | 'missing';
  evidenceIds?: string[];
  evidence?: { itemId: string; text: string }[];
}
