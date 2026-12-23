import React, { useMemo, useState } from "react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Search, ThumbsUp, ThumbsDown } from "lucide-react";
import { cn, type OOBStyleProps, resolveStyleProps } from "@/lib/utils";

export type FAQItem = {
  id: string;
  question: string;
  answer: string | React.ReactNode;
  category?: string;
  badge?: { label: string; variant?: "default" | "secondary" | "destructive" | "outline" };
  keywords?: string[];
};

export type FAQCategory = {
  id: string;
  label: string;
  description?: string;
  count?: number;
};

export type OOBFAQAccordionProps = {
  items: FAQItem[];
  title?: string;
  description?: string | React.ReactNode;
  searchEnabled?: boolean;
  searchPlaceholder?: string;
  categories?: FAQCategory[];
  groupByCategory?: boolean;
  defaultCategory?: string;
  defaultOpen?: string | string[];
  type?: "single" | "multiple";
  collapsible?: boolean;
  variant?: "default" | "bordered" | "separated" | "card" | "glass";
  categoryStyle?: "buttons" | "chips";
  helpfulRating?: boolean;
  onHelpfulVote?: (itemId: string, value: "up" | "down") => void;
  helpfulPrompt?: string;
  footer?: React.ReactNode;
  emptyMessage?: string;
  alignment?: "left" | "center";
  containerized?: boolean;
  sectionType?: "neutral" | "branded" | "muted";
  className?: string;
  headerClassName?: string;
  itemClassName?: string;
  searchClassName?: string;
  categoriesClassName?: string;
} & OOBStyleProps;

const sectionClassFor = (sectionType: OOBFAQAccordionProps["sectionType"]) => {
  switch (sectionType) {
    case "branded":
      return "section-branded";
    case "muted":
      return "bg-muted text-foreground";
    case "neutral":
    default:
      return "";
  }
};

const matchesQuery = (item: FAQItem, query: string) => {
  if (!query) return true;
  const q = query.toLowerCase().trim();
  if (!q) return true;
  if (item.question.toLowerCase().includes(q)) return true;
  if (
    typeof item.answer === "string" &&
    item.answer.toLowerCase().includes(q)
  )
    return true;
  if (item.keywords?.some((k) => k.toLowerCase().includes(q))) return true;
  return false;
};

const HelpfulPrompt: React.FC<{
  itemId: string;
  prompt?: string;
  onVote?: (id: string, v: "up" | "down") => void;
}> = ({ itemId, prompt, onVote }) => {
  const [voted, setVoted] = useState<"up" | "down" | null>(null);
  const handle = (v: "up" | "down") => {
    setVoted(v);
    onVote?.(itemId, v);
  };
  return (
    <div className="mt-3 flex items-center gap-3 text-sm">
      <span className="text-muted-foreground">
        {prompt || "Was this helpful?"}
      </span>
      <div className="flex gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => handle("up")}
            aria-label="This was helpful"
            aria-pressed={voted === "up"}
          >
            <ThumbsUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => handle("down")}
            aria-label="This was not helpful"
            aria-pressed={voted === "down"}
          >
            <ThumbsDown className="h-3.5 w-3.5" />
          </Button>
      </div>
      <span role="status" aria-live="polite" aria-atomic="true" className="text-muted-foreground">
        {voted ? "Thanks for your feedback!" : ""}
      </span>
    </div>
  );
};

type AccordionSingleProps = {
  type: "single";
  collapsible?: boolean;
  defaultValue?: string;
};

type AccordionMultipleProps = {
  type: "multiple";
  defaultValue?: string[];
};

const renderAccordion = (
  visibleItems: FAQItem[],
  type: "single" | "multiple",
  collapsible: boolean,
  defaultOpen: OOBFAQAccordionProps["defaultOpen"],
  variant: NonNullable<OOBFAQAccordionProps["variant"]>,
  helpfulRating: boolean,
  helpfulPrompt: OOBFAQAccordionProps["helpfulPrompt"],
  onHelpfulVote: OOBFAQAccordionProps["onHelpfulVote"],
  itemClassName?: string,
) => {
  const itemClasses = cn(
    variant === "bordered" && "border border-border rounded-lg px-4",
    variant === "separated" && "border border-border rounded-lg px-4 mb-3",
    variant === "card" &&
      "border border-border rounded-lg px-4 bg-card shadow-sm mb-3 transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]",
    variant === "glass" &&
      "surface-glass border border-border rounded-lg px-4 mb-3 transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-2)]",
    itemClassName,
  );

  const accordionProps =
    type === "single"
      ? ({
          type: "single",
          collapsible,
          defaultValue:
            typeof defaultOpen === "string" ? defaultOpen : undefined,
        } as AccordionSingleProps)
      : ({
          type: "multiple",
          defaultValue: Array.isArray(defaultOpen)
            ? defaultOpen
            : defaultOpen
            ? [defaultOpen]
            : undefined,
        } as AccordionMultipleProps);

  return (
    <Accordion {...(accordionProps as any)} className="w-full">
      {visibleItems.map((item) => (
        <AccordionItem key={item.id} value={item.id} className={itemClasses}>
          <AccordionTrigger className={cn("text-left", variant !== "default" && "py-5")}>
            <span className="flex flex-1 items-center gap-2 pr-2">
              <span className="font-medium">{item.question}</span>
              {item.badge ? (
                <Badge
                  variant={item.badge.variant || "secondary"}
                  className="ml-2"
                >
                  {item.badge.label}
                </Badge>
              ) : null}
            </span>
          </AccordionTrigger>
          <AccordionContent>
            <div className="prose-sm max-w-none text-muted-foreground leading-relaxed">
              {item.answer}
            </div>
            {helpfulRating ? (
              <HelpfulPrompt
                itemId={item.id}
                prompt={helpfulPrompt}
                onVote={onHelpfulVote}
              />
            ) : null}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
};

const OOBFAQAccordion: React.FC<OOBFAQAccordionProps> = ({
  items,
  title,
  description,
  searchEnabled = false,
  searchPlaceholder = "Search questions...",
  categories,
  groupByCategory = false,
  defaultCategory,
  defaultOpen,
  type = "single",
  collapsible = true,
  variant = "default",
  categoryStyle = "buttons",
  helpfulRating = false,
  onHelpfulVote,
  helpfulPrompt,
  footer,
  emptyMessage = "No matching questions found.",
  alignment = "left",
  containerized = false,
  sectionType = "neutral",
  className,
  headerClassName,
  itemClassName,
  searchClassName,
  categoriesClassName,
  borderStyle,
  borderWidth,
  borderColor,
  borderRadius,
  padding,
  style,
}) => {
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string | null>(
    defaultCategory ?? null,
  );

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (
        activeCategory &&
        activeCategory !== "all" &&
        item.category !== activeCategory
      ) {
        return false;
      }
      return matchesQuery(item, query);
    });
  }, [items, activeCategory, query]);

  const isCentered = alignment === "center";

  const grouped = useMemo(() => {
    if (!groupByCategory || !categories) return null;
    const groups = new Map<string, FAQItem[]>();
    for (const cat of categories) {
      groups.set(cat.id, []);
    }
    const orphan: FAQItem[] = [];
    for (const item of filtered) {
      if (item.category && groups.has(item.category)) {
        groups.get(item.category)!.push(item);
      } else {
        orphan.push(item);
      }
    }
    return { groups, orphan };
  }, [filtered, groupByCategory, categories]);
  const oobStyle = resolveStyleProps({ borderStyle, borderWidth, borderColor, borderRadius, padding, style });

  return (
    <section
      className={cn(
        "w-full",
        sectionClassFor(sectionType),
        containerized && "container mx-auto px-4",
        className,
      )}
      style={oobStyle}
    >
      {(title || description) && (
        <header
          className={cn(
            "mb-6",
            isCentered && "text-center",
            headerClassName,
          )}
        >
          {title ? (
            <h2 className="text-2xl md:text-3xl font-bold tracking-tight">
              {title}
            </h2>
          ) : null}
          {description ? (
            <p
              className={cn(
                "mt-2 text-muted-foreground max-w-2xl",
                isCentered && "mx-auto",
              )}
            >
              {description}
            </p>
          ) : null}
        </header>
      )}

      {searchEnabled ? (
        <div
          className={cn(
            "mb-6",
            isCentered && "max-w-xl mx-auto",
            searchClassName,
          )}
        >
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              type="search"
              placeholder={searchPlaceholder}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9"
              aria-label="Search FAQs"
            />
          </div>
        </div>
      ) : null}

      {categories && categories.length > 0 && !groupByCategory ? (
        <div
          className={cn(
            "mb-5 flex flex-wrap gap-2",
            isCentered && "justify-center",
            categoriesClassName,
          )}
        >
          <Button
            type="button"
            variant={categoryStyle === "chips" ? "ghost" : activeCategory === null || activeCategory === "all" ? "default" : "outline"}
            size="sm"
            className={cn(categoryStyle === "chips" && "rounded-full bg-muted text-muted-foreground hover:bg-muted", categoryStyle === "chips" && (activeCategory === null || activeCategory === "all") && "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground")}
            onClick={() => setActiveCategory("all")}
          >
            All
          </Button>
          {categories.map((cat) => (
            <Button
              key={cat.id}
              type="button"
              variant={categoryStyle === "chips" ? "ghost" : activeCategory === cat.id ? "default" : "outline"}
              size="sm"
              className={cn(categoryStyle === "chips" && "rounded-full bg-muted text-muted-foreground hover:bg-muted", categoryStyle === "chips" && activeCategory === cat.id && "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground")}
              onClick={() => setActiveCategory(cat.id)}
            >
              {cat.label}
              {cat.count !== undefined ? (
                <Badge variant="secondary" className="ml-2 h-4 px-1.5 text-[10px]">
                  {cat.count}
                </Badge>
              ) : null}
            </Button>
          ))}
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <p className="py-8 text-center text-muted-foreground">{emptyMessage}</p>
      ) : grouped ? (
        <div className="space-y-8">
          {categories!.map((cat) => {
            const groupItems = grouped.groups.get(cat.id) || [];
            if (groupItems.length === 0) return null;
            return (
              <div key={cat.id}>
                <h3 className="text-lg font-semibold mb-3">{cat.label}</h3>
                {cat.description ? (
                  <p className="mb-3 text-sm text-muted-foreground">
                    {cat.description}
                  </p>
                ) : null}
                {renderAccordion(
                  groupItems,
                  type,
                  collapsible,
                  defaultOpen,
                  variant,
                  helpfulRating,
                  helpfulPrompt,
                  onHelpfulVote,
                  itemClassName,
                )}
              </div>
            );
          })}
          {grouped.orphan.length > 0 ? (
            <div>
              <h3 className="text-lg font-semibold mb-3">Other</h3>
              {renderAccordion(
                grouped.orphan,
                type,
                collapsible,
                defaultOpen,
                variant,
                helpfulRating,
                helpfulPrompt,
                onHelpfulVote,
                itemClassName,
              )}
            </div>
          ) : null}
        </div>
      ) : (
        renderAccordion(
          filtered,
          type,
          collapsible,
          defaultOpen,
          variant,
          helpfulRating,
          helpfulPrompt,
          onHelpfulVote,
          itemClassName,
        )
      )}

      {footer ? (
        <div
          className={cn(
            "mt-8 pt-6 border-t border-border",
            isCentered && "text-center",
          )}
        >
          {footer}
        </div>
      ) : null}
    </section>
  );
};

export { OOBFAQAccordion };
export default OOBFAQAccordion;
