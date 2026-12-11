export interface OperationsAmount {
  currency: string;
  amountMinor: number;
  orders: number;
}

export interface OperationsTotals {
  totalUsers: number | null;
  newUsersToday: number | null;
  newUsersYesterday: number | null;
  payingUsers: number | null;
  payingUsers30d: number | null;
  amounts: OperationsAmount[] | null;
  downloads7d: number | null;
}

export interface OperationsRegistration {
  date: string;
  newUsers: number | null;
}

export interface OperationsDownload {
  label: string;
  total: number;
  today: number;
  sevenDays: number;
}

export interface OperationsAudience {
  title: string;
  text: string;
}

export interface OperationsMetrics {
  asOf: string;
  metrics: OperationsTotals;
  registrations: OperationsRegistration[];
  downloads: OperationsDownload[] | null;
  audience: OperationsAudience[];
}

export interface OperationsReport {
  date: string;
  asOf: string | null;
  metrics: OperationsTotals;
  registrations: OperationsRegistration[];
  audience: OperationsAudience[];
  headhunter: { status: string; text: string; stages: { label: string; value: number | null }[] };
  activities: { time: string | null; title: string; description: string; status: string }[];
  competitors: { name: string; status: string; date: string | null; description: string; url: string }[];
  analysis: { topic: string; observation: string; action: string }[];
  sources: { label: string; url: string }[];
  notes: string[];
}

export interface OperationsData {
  live: OperationsMetrics | null;
  reports: OperationsReport[];
}
