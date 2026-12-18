// Mirrors of the server types (admin cannot import server code).

export type VariantInput = {
  id?: number;
  sku: string;
  price: number;
  tax: number;
  /** Initial stock of a new variant; the server ignores it for existing ones. */
  stock: number;
  /** Signed manual adjustment for an existing variant (absent = none). */
  stockAdjustment?: number;
  /** Idempotency key minted when the adjustment is confirmed. */
  stockAdjustmentKey?: string;
  /** The stock the admin saw when setting a new value (the server refuses if it moved since). */
  stockExpected?: number;
  weight: number;
  width: number;
  height: number;
  depth: number;
  active: boolean;
  /** The "was" price in cents; when set it must be above `price`. Omitted = unchanged. */
  compareAtPrice?: number | null;
  /** The variant's text per locale: composed by the server from its values (read only). */
  translations?: Record<string, { option: string }>;
  /** One value key per option, in option order. */
  optionValueKeys?: string[];
};

/** A value of a product option; `key` is `id-<id>` for saved ones, any unique string for new ones. */
export type OptionValueInput = {
  key: string;
  id?: number;
  translations: Record<string, { label: string }>;
};

/** A product option (Size, Colour…) and its ordered values. */
export type OptionInput = {
  key: string;
  id?: number;
  translations: Record<string, { name: string }>;
  values: OptionValueInput[];
};

export type ProductInput = {
  active: boolean;
  translations: Record<
    string,
    { name: string; slug?: string; shortDescription?: string; description: string }
  >;
  variants: VariantInput[];
  /** The product's options; variants are combinations of their values. */
  options?: OptionInput[];
  // Organization fields: omitted = unchanged on update (empty on create); null clears.
  categoryId?: number | null;
  tagIds?: number[];
  /** Reused by name or created; merged with `tagIds`. */
  tagNames?: string[];
  /** The full set of MANUAL collections. */
  collectionIds?: number[];
  /** Customs data (spec 10): HS code (6–10 digits) and ISO-2 country of origin; null clears. */
  hsCode?: string | null;
  originCountry?: string | null;
};

export type ProductListFilters = {
  categoryId?: number;
  tagId?: number;
  collectionId?: number;
};

export type FieldError = {
  path: string;
  code:
    | 'required'
    | 'min_variants'
    | 'duplicate_sku'
    | 'invalid_number'
    | 'out_of_range'
    | 'VARIANT_IN_ORDERS'
    | 'PRODUCT_IN_ORDERS'
    | 'STOCK_CHANGED'
    | 'compare_at_not_above_price'
    | 'too_long'
    | 'duplicate_option'
    | 'duplicate_value'
    | 'min_values'
    | 'incomplete_combination'
    | 'duplicate_combination'
    | 'single_variant'
    | 'too_many_variants'
    | 'options_required'
    | 'unknown'
    | 'automated_collection'
    | 'too_many'
    | 'invalid';
};

export type ImageRecord = {
  id: number;
  name: string;
  width: number;
  height: number;
  sizeBytes: number;
  url: string;
  position: number;
  /** The gallery's cover (one per gallery): reordering never changes it. */
  cover: boolean;
};

export type ProductListItem = {
  id: number;
  name: string;
  thumbnailUrl: string | null;
  skus: string[];
  priceMin: number;
  priceMax: number;
  stockTotal: number;
  variantCount: number;
  hasNegativeStock: boolean;
  active: boolean;
  /** 1-based rank in the catalog order of all products (also when searching). */
  position: number;
};

export type ProductDetail = Omit<
  ProductInput,
  'variants' | 'categoryId' | 'tagIds' | 'tagNames' | 'collectionIds' | 'options'
> & {
  /** Saved options; a value is not deletable once one of its variants was ordered. */
  options: (Omit<OptionInput, 'values'> & {
    id: number;
    values: (OptionValueInput & { id: number; deletable: boolean })[];
  })[];
  id: number;
  images: ImageRecord[];
  /** False once the product is in any order: it can only be deactivated. */
  deletable: boolean;
  categoryId: number | null;
  /** Root first, names in the default locale. */
  categoryPath: { id: number; name: string }[];
  tags: { id: number; name: string }[];
  /** Manual and automated collections the product is in. */
  collections: { id: number; title: string; type: 'MANUAL' | 'AUTOMATED' }[];
  variants: (VariantInput & {
    id: number;
    images: ImageRecord[];
    deletable: boolean;
    compareAtPrice: number | null;
  })[];
};

export type EcommerceLocales = {
  defaultLocale: string;
  locales: { code: string; name: string }[];
  aiAvailable: boolean;
};

export type ProductListParams = { page?: number; search?: string; locale?: string };

export type ProductListResult = {
  results: ProductListItem[];
  pagination: Record<string, any>;
  /** How many products the catalog order has (the range of "Move to position"). */
  catalogTotal: number;
};

export type TranslateInput = {
  sourceLocale: string;
  targetLocales: string[];
  strings: Record<string, string>;
};

export type TranslateOutput = {
  translations: Record<string, Record<string, string>>;
  failed: any;
  /** Why strings failed: the AI provider's reasons (no secrets). */
  errors?: string[];
};
