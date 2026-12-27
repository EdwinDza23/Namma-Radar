import { Plus } from 'lucide-react'
import { Badge } from '../../../components/ui/badge'
import { Button } from '../../../components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../components/ui/card'
import {
  EVENT_TEMPLATE_GROUPS,
  listEventTemplates,
  type EventTemplateGroup,
} from '../../ecosystem/event-templates.ts'
import { EventIcon } from '../../shared/event-icon.tsx'

export type TemplatesGalleryProps = {
  onCreateFromTemplate: (templateId: string) => void
  onCreateBlank: () => void
}

/**
 * Curated blueprint gallery for creating new festivals, seasonal campaigns,
 * city-wide celebrations, and special mobility experiences in one click.
 */
export function TemplatesGallery({
  onCreateFromTemplate,
  onCreateBlank,
}: TemplatesGalleryProps) {
  const templatesByGroup = (group: EventTemplateGroup) => listEventTemplates(group)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Event Blueprints & Ecosystem Templates</h2>
          <p className="text-xs text-muted-foreground">
            Launch new festivals, seasonal campaigns, civic celebrations, or special mobility
            experiences without modifying application code.
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={onCreateBlank}>
          <Plus size={14} />
          Blank Draft Event
        </Button>
      </div>

      {EVENT_TEMPLATE_GROUPS.map((group) => {
        const items = templatesByGroup(group.id)
        if (items.length === 0) return null
        return (
          <section key={group.id} className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold">{group.label}</h3>
              <p className="text-xs text-muted-foreground">{group.description}</p>
            </div>
            <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {items.map((tpl) => (
                <Card key={tpl.id} className="gap-3 py-4">
                  <CardHeader className="px-4">
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className="grid size-9 shrink-0 place-items-center rounded-lg text-white shadow-xs"
                        style={{ backgroundColor: tpl.accentColor }}
                      >
                        <EventIcon icon={tpl.icon} size={18} />
                      </span>
                      <Badge variant="outline" className="capitalize text-[10px]">
                        {tpl.category}
                      </Badge>
                    </div>
                    <CardTitle className="pt-2 text-sm">{tpl.name}</CardTitle>
                    <CardDescription className="text-xs leading-relaxed">
                      {tpl.description}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="mt-auto px-4 space-y-3">
                    <div className="flex flex-wrap gap-1">
                      {tpl.tags.slice(0, 4).map((tag) => (
                        <Badge key={tag} variant="secondary" className="text-[10px]">
                          {tag}
                        </Badge>
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      className="w-full"
                      onClick={() => onCreateFromTemplate(tpl.id)}
                    >
                      <Plus size={12} />
                      Use Template
                    </Button>
                  </CardContent>
                </Card>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
