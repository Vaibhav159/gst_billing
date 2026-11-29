import { useState, useRef, useEffect } from "react";
import { Search, ChevronDown } from "lucide-react";
import { cn } from "@/utils/utils";
import { phoneDigits } from "@/utils/phone";

interface Option {
  value: string;
  label: string;
  sublabel?: string;
  // Matched as typed, not shown (B-41): a customer's mobile.
  keywords?: string;
}

interface SearchableSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  // Sizes the wrapper; triggerClassName styles the box itself, as the bill form's line picker sets its height (B-06).
  className?: string;
  triggerClassName?: string;
  // Told what is typed, for a page whose options are only some of them to ask its server for more (B-08).
  onSearch?: (text: string) => void;
  // What an empty list says, while that page asks or when it couldn't (review of G6).
  emptyText?: string;
  // The picker's name for a screen reader, read with what it holds: "Customer: LOCAL BUYER" (B-38). `id` is its
  // button's, for a <label htmlFor> beside it.
  id?: string;
  label?: string;
}

export default function SearchableSelect({
  value,
  onChange,
  options,
  placeholder = "Search...",
  className,
  triggerClassName,
  onSearch,
  emptyText = "No results found",
  id,
  label,
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const [openUpward, setOpenUpward] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedOption = options.find((o) => String(o.value) === String(value));

  // By name, by what it shows beside it (a GSTIN, an HSN), or by its keywords (a mobile, B-41): a customer a server
  // found by GSTIN or mobile showed as no result. A search written as a mobile is, "98290 12345", "98290-12345" or
  // "+91 98290 12345", is also matched by its digits (review of B-41).
  const typed = search.toLowerCase();
  const typedPhone = /^[\d\s()+.-]+$/.test(search.trim()) ? phoneDigits(search) : "";
  const filtered = search.trim()
    ? options.filter((o) => `${o.label}\n${o.sublabel || ""}\n${o.keywords || ""}`.toLowerCase().includes(typed)
      || (!!typedPhone && !!o.keywords && o.keywords.replace(/\D/g, "").includes(typedPhone)))
    : options;

  // Close on click outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setSearch("");
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  // Scroll highlighted item into view
  useEffect(() => {
    if (highlightIdx >= 0 && listRef.current) {
      const el = listRef.current.children[highlightIdx] as HTMLElement;
      el?.scrollIntoView({ block: "nearest" });
    }
  }, [highlightIdx]);

  const open = () => {
    // Decide whether to open upward or downward
    if (containerRef.current) {
      const rect = containerRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      const dropdownHeight = 240; // approx max-h-48 (192px) + search bar (~48px)
      setOpenUpward(spaceBelow < dropdownHeight && rect.top > dropdownHeight);
    }
    setIsOpen(true);
    setHighlightIdx(-1);
  };

  // Focus goes back to the picker (B-23): it fell to the page, so Tab started
  // again from the top and letter keys reached the page's shortcuts.
  const close = () => {
    setIsOpen(false);
    setSearch("");
    setTimeout(() => triggerRef.current?.focus(), 0);
  };

  const select = (val: string) => {
    onChange(val);
    close();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightIdx((p) => (p + 1) % filtered.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightIdx((p) => (p <= 0 ? filtered.length - 1 : p - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      // The marked option; typing marks the top match (B-23: with three
      // matches Enter used to pick nothing). A lone option needs no marking.
      const pick = filtered[highlightIdx] ?? (filtered.length === 1 ? filtered[0] : undefined);
      if (pick) select(pick.value);
    } else if (e.key === "Escape") {
      close();
    }
  };

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      {/* Trigger button */}
      <button
        ref={triggerRef}
        id={id}
        aria-label={label && `${label}: ${selectedOption ? selectedOption.label : placeholder}`}
        type="button"
        onClick={() => (isOpen ? setIsOpen(false) : open())}
        // Tab to the picker and type: the first letter opens the search with it (B-23).
        onKeyDown={(e) => {
          if (isOpen || e.key.length !== 1 || e.key === " " || e.ctrlKey || e.metaKey || e.altKey) return;
          e.preventDefault();
          open();
          setSearch(e.key);
          onSearch?.(e.key);
          setHighlightIdx(0);
        }}
        className={cn(
          "premium-select w-full text-left flex items-center justify-between gap-2",
          !selectedOption && "text-muted-foreground",
          triggerClassName
        )}
      >
        <span className="truncate text-[13px]" title={selectedOption ? selectedOption.label : placeholder}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown className={cn("w-3.5 h-3.5 text-muted-foreground shrink-0 transition-transform", isOpen && "rotate-180")} />
      </button>

      {/* Dropdown */}
      {isOpen && (
        <div
          className={cn(
            "absolute z-[100] min-w-[240px] w-full bg-popover border border-border/60 rounded-xl shadow-xl overflow-hidden animate-in fade-in duration-150",
            openUpward ? "bottom-full mb-1 slide-in-from-bottom-1" : "top-full mt-1 slide-in-from-top-1"
          )}>
          {/* Search input */}
          <div className="flex items-center gap-2 px-3 py-2 border-b border-border/40">
            <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
            <input
              ref={inputRef}
              // Focused as it appears (B-23): a focus deferred with setTimeout
              // let the first letters typed after opening land on the button.
              autoFocus
              type="text"
              value={search}
              onChange={(e) => { setSearch(e.target.value); onSearch?.(e.target.value); setHighlightIdx(e.target.value.trim() ? 0 : -1); }}
              onKeyDown={handleKeyDown}
              placeholder={placeholder}
              className="w-full bg-transparent text-[13px] text-foreground placeholder:text-muted-foreground outline-none"
            />
          </div>

          {/* Options list */}
          <div ref={listRef} className="max-h-48 overflow-y-auto py-1" style={{ scrollbarWidth: "thin" }}>
            {filtered.length === 0 ? (
              <div className="px-3 py-4 text-center text-[12px] text-muted-foreground">{emptyText}</div>
            ) : (
              filtered.map((opt, idx) => (
                <div
                  key={opt.value}
                  onClick={() => select(opt.value)}
                  className={cn(
                    "px-3 py-2 cursor-pointer text-[13px] text-foreground transition-colors flex items-center justify-between",
                    "hover:bg-primary/8",
                    idx === highlightIdx && "bg-primary/10",
                    opt.value === value && "font-semibold text-primary"
                  )}
                >
                  <span className="truncate" title={opt.label}>{opt.label}</span>
                  {opt.sublabel && <span className="text-[10px] text-muted-foreground font-mono ml-2 shrink-0">{opt.sublabel}</span>}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
