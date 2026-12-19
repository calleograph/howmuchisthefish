export interface SyncedUser {
  email: string;
  firstName: string;
  lastName: string;
  department?: string;
  position?: string;
  groupName?: string;
}

export interface AdapterResult {
  users: SyncedUser[];
  errors: string[];
  pages: number;
  skipped: number;
}
