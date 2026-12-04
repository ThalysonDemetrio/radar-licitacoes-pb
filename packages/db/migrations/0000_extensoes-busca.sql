-- Base do Full-Text Search em português: remoção de acentos e similaridade por trigramas.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
--> statement-breakpoint
-- unaccent() é STABLE e não pode ser usada em coluna GENERATED nem em índice.
-- O wrapper com dicionário e schema qualificados é IMMUTABLE de verdade e independe do search_path.
CREATE FUNCTION public.immutable_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
  AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;
