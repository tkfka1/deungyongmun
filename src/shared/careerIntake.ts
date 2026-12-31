export const intakeTopics = ['role', 'location', 'level', 'experience', 'projects', 'skills', 'education', 'certifications'] as const;
export type IntakeTopic = (typeof intakeTopics)[number];

export interface CareerIntake {
  role: string;
  location: string;
  level: '' | 'entry' | 'experienced';
  skipped: IntakeTopic[];
  revision: string;
  next: { topic: IntakeTopic; question: string; itemId?: string } | null;
}
