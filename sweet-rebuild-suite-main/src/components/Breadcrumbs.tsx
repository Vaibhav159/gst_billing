import { Link } from "react-router-dom";
import { ChevronRight, Home } from "lucide-react";
import { cn } from "@/utils/utils";

interface BreadcrumbItem {
  label: string;
  href?: string;
}

interface BreadcrumbsProps {
  items: BreadcrumbItem[];
  className?: string;
}

// When the trail is wider than the screen (a long customer name on a 320 px phone), its crumbs give way with "…",
// the linked ones first and the page's own last, instead of running past the edge, where the page now cuts them off.
export default function Breadcrumbs({ items, className }: BreadcrumbsProps) {
  return (
    <nav aria-label="breadcrumb" className={cn("flex items-center gap-1.5 text-[13px] text-muted-foreground min-w-0", className)}>
      <Link to="/" className="flex items-center gap-1.5 hover:text-foreground transition-colors shrink-0">
        <Home className="w-3.5 h-3.5" />
        <span>Dashboard</span>
      </Link>
      {items.map((item, i) => (
        <span key={i} className={cn("flex items-center gap-1.5 min-w-0", !item.href && "shrink-[0.2]")}>
          <ChevronRight className="w-3 h-3 shrink-0" />
          {item.href ? (
            <Link to={item.href} className="hover:text-foreground transition-colors truncate">
              {item.label}
            </Link>
          ) : (
            <span className="text-foreground font-medium truncate">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}
