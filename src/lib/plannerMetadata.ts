import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";

const metadataSchema = z.object({
  signals: z.number().int().nonnegative(),
  partners: z.number().int().nonnegative(),
  partner_names: z.array(z.string()),
  chips: z.array(z.string()),
  attribute_count: z.number().int().nonnegative(),
  fields: z.array(z.string()),
});

export type PlannerMetadata = z.infer<typeof metadataSchema>;

export async function getPlannerMetadata(): Promise<PlannerMetadata> {
  const { data, error } = await supabase.rpc("planner_public_metadata");
  if (error) throw error;
  return metadataSchema.parse(data);
}