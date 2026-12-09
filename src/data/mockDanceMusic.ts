import { Song, UserProfile, ActivityLogEntry } from '../types';

export const MOCK_TEACHER_USER: UserProfile = {
  id: 'teacher-001',
  username: 'veda',
  fullName: 'Guru Veda',
  role: 'TEACHER',
  status: 'APPROVED',
  createdAt: '2024-01-01T00:00:00Z',
};

export const MOCK_STUDENT_USER: UserProfile = {
  id: 'student-001',
  username: 'sk',
  fullName: 'SK',
  role: 'STUDENT',
  status: 'APPROVED',
  createdAt: '2024-03-15T00:00:00Z',
};

export const SAMPLE_KUCHIPUDI_SONGS: Song[] = [];

export const SAMPLE_ACTIVITY_LOGS: ActivityLogEntry[] = [];
