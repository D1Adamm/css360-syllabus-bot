import {
  Activity,
  BookOpen,
  Box,
  ChartNoAxesColumn,
  Check,
  ChevronRight,
  ClipboardCheck,
  CloudUpload,
  Columns2,
  Copy,
  Download,
  Ellipsis,
  FileText,
  GraduationCap,
  House,
  type LucideIcon,
  ListChecks,
  Menu,
  MessageCircleQuestion,
  MessageSquarePlus,
  MessageSquareText,
  PanelLeft,
  Plus,
  Search,
  Server,
  SlidersHorizontal,
  SquarePen,
  TriangleAlert,
  User,
  Users,
  X,
} from 'lucide-react';

/**
 * The single place the icon library is referenced.
 *
 * Components ask for a *meaning* (`"syllabus"`), never a vendor icon name, so
 * the library can be swapped or an icon re-chosen in one file. Keep this list
 * small and semantic — if a new entry does not describe a concept in the
 * product, it probably does not belong.
 */
export const ICON_REGISTRY = {
  syllabus: FileText,
  course: GraduationCap,
  contribute: MessageSquarePlus,
  compare: Columns2,
  evaluate: ClipboardCheck,
  students: Users,
  review: SquarePen,
  model: Box,
  status: Activity,
  admin: SlidersHorizontal,
  upload: CloudUpload,
  copy: Copy,
  success: Check,
  error: X,
  warning: TriangleAlert,
  settings: SlidersHorizontal,
  search: Search,
  add: Plus,
  menu: Menu,
  next: ChevronRight,
  reading: BookOpen,
  server: Server,
  todo: ListChecks,
  person: User,
  activity: Activity,
  home: House,
  ask: MessageCircleQuestion,
  questions: MessageSquareText,
  results: ChartNoAxesColumn,
  panel: PanelLeft,
  download: Download,
  more: Ellipsis,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICON_REGISTRY;
