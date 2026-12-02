import {
  Bot,
  Boxes,
  Calendar,
  ClipboardList,
  Clock,
  Code2,
  Database,
  Filter,
  GitBranch,
  GitMerge,
  Globe,
  HardDrive,
  Layers,
  ListTree,
  Mail,
  MailCheck,
  MessageSquare,
  Play,
  Plug,
  Repeat,
  Send,
  Server,
  SlidersHorizontal,
  Sparkles,
  Split,
  StickyNote,
  Table2,
  Timer,
  Webhook,
} from 'lucide-react';

const ICON_MAP = {
  Play,
  Webhook,
  Clock,
  ClipboardList,
  MessageSquare,
  Server,
  GitBranch,
  Split,
  Filter,
  SlidersHorizontal,
  GitMerge,
  ListTree,
  Layers,
  Repeat,
  Timer,
  Code2,
  Globe,
  Mail,
  Table2,
  HardDrive,
  Calendar,
  Send,
  MailCheck,
  Database,
  Bot,
  Sparkles,
  Boxes,
  Plug,
  StickyNote,
} as const;

export function NodeIcon({
  name,
  className = 'w-4 h-4',
  style,
}: {
  name: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const IconComp = ICON_MAP[name as keyof typeof ICON_MAP] || Play;
  return <IconComp className={className} style={style} />;
}
