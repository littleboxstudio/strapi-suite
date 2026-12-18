import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useNavigate } from 'react-router-dom';
import { useNotification } from '@strapi/strapi/admin';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import { ArrowsVertical, Drag } from '@strapi/icons';
import {
  Box,
  Button,
  Dots,
  Flex,
  IconButton,
  Loader,
  NextLink,
  PageLink,
  Pagination,
  PreviousLink,
  Searchbar,
  SearchForm,
  Table,
  Tbody,
  Td,
  Th,
  Thead,
  Tooltip,
  Tr,
  Typography,
  VisuallyHidden,
} from '@strapi/design-system';
import config from '../../core/config';
import { getTranslation } from '../../core/utils/getTranslation';
import FetchProducts from '../usecases/fetchProducts';
import FetchEcommerceLocales from '../usecases/fetchEcommerceLocales';
import EmptyProducts from '../illustrations/EmptyProducts';
import { useFormatCents } from '../hooks/useCurrency';
import { pageWindow } from '../utils/pagination';
import type { ProductListItem } from '../types';
import { ToneBadge } from '../components/orders/StatusBadges';
import { MoveProductDialog } from '../components/products/MoveProductDialog';
import MoveProduct from '../usecases/moveProduct';
import { dropPosition, moveItem } from '../utils/productOrder';

const SEARCH_DEBOUNCE_MS = 300;
const THUMBNAIL_SIZE = 36;

type PageInfo = { page: number; pageCount: number; pageSize: number };

type DragHandle = {
  /** Disabled while searching (a page of search results is not a slice of the catalog). */
  disabled: boolean;
  label: string;
  disabledHint: string;
};

/** A table row sortable by its handle (the first cell); `children` are the other cells. */
const SortableProductRow = ({
  id,
  dimmed,
  handle,
  children,
}: {
  id: number;
  dimmed: boolean;
  handle: DragHandle;
  children: ReactNode;
}) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id, disabled: handle.disabled });
  const button = (
    <button
      type="button"
      ref={setActivatorNodeRef}
      {...attributes}
      {...listeners}
      aria-label={handle.disabled ? handle.disabledHint : handle.label}
      disabled={handle.disabled}
      style={{
        display: 'flex',
        background: 'none',
        border: 0,
        padding: 4,
        color: 'inherit',
        cursor: handle.disabled ? 'not-allowed' : isDragging ? 'grabbing' : 'grab',
        opacity: handle.disabled ? 0.4 : 1,
        touchAction: 'none',
      }}
    >
      <Drag />
    </button>
  );
  return (
    <Tr
      style={{
        opacity: dimmed ? 0.5 : 1,
        transform: CSS.Transform.toString(transform),
        transition,
        position: 'relative',
        zIndex: isDragging ? 1 : undefined,
      }}
      background={isDragging ? 'neutral0' : undefined}
    >
      <Td>
        {/* The design system's Tr takes no ref: the sortable node is this cell's row. */}
        <span ref={(el) => setNodeRef(el ? (el.closest('tr') as HTMLElement | null) : null)}>
          {handle.disabled ? (
            <Tooltip label={handle.disabledHint}>
              <span style={{ display: 'inline-flex' }}>{button}</span>
            </Tooltip>
          ) : (
            button
          )}
        </span>
      </Td>
      {children}
    </Tr>
  );
};

const ProductListPage = () => {
  const formatCents = useFormatCents();
  const { toggleNotification } = useNotification();
  const { formatMessage, locale: uiLocale } = useIntl();
  const navigate = useNavigate();
  const basePath = `/plugins/${config.pluginId}/ecommerce/products`;
  const t = (id: string) => formatMessage({ id: getTranslation(id) });

  const [items, setItems] = useState<ProductListItem[]>([]);
  const [pagination, setPagination] = useState<PageInfo>({ page: 1, pageCount: 1, pageSize: 50 });
  const [catalogTotal, setCatalogTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [searchTerm, setSearchTerm] = useState('');
  const [search, setSearch] = useState('');
  const [defaultLocale, setDefaultLocale] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [moving, setMoving] = useState(false);
  const [moveTarget, setMoveTarget] = useState<ProductListItem | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    new FetchEcommerceLocales()
      .execute()
      .then((data) => setDefaultLocale(data.defaultLocale))
      .catch(() => setError(true));
  }, []);

  // Debounced: a new search term always goes back to the first page.
  useEffect(() => {
    if (searchTerm === search) return undefined;
    const timer = setTimeout(() => {
      setSearch(searchTerm);
      setPage(1);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchTerm, search]);

  useEffect(() => {
    if (!defaultLocale) return;
    const current = ++requestId.current;
    setLoading(true);
    new FetchProducts()
      .execute({ page, search: search || undefined, locale: defaultLocale })
      .then((data) => {
        if (current !== requestId.current) return;
        setItems(data.results);
        setPagination({
          page: data.pagination.page ?? page,
          pageCount: data.pagination.pageCount ?? 1,
          pageSize: data.pagination.pageSize ?? 50,
        });
        setCatalogTotal(data.catalogTotal ?? data.pagination.total ?? 0);
        setError(false);
        setLoading(false);
      })
      .catch(() => {
        if (current !== requestId.current) return;
        setError(true);
        setLoading(false);
      });
  }, [defaultLocale, page, search, reloadKey]);

  /**
   * Saves a product's catalog place, then reloads the page. `optimistic`: the rows as they look
   * after the move, shown meanwhile; an error puts the previous rows back.
   */
  const moveTo = async (
    item: ProductListItem,
    position: number,
    optimistic?: ProductListItem[]
  ) => {
    if (moving) return;
    const previous = items;
    if (optimistic) setItems(optimistic);
    setMoving(true);
    try {
      await new MoveProduct().execute(item.id, position);
      toggleNotification({ type: 'success', message: t('ecommerce.products.order.saved') });
      setReloadKey((k) => k + 1);
    } catch {
      setItems(previous);
      toggleNotification({ type: 'danger', message: t('ecommerce.products.order.saveError') });
    } finally {
      setMoving(false);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = items.findIndex((i) => i.id === active.id);
    const to = items.findIndex((i) => i.id === over.id);
    const position = dropPosition(items, from, to);
    if (position === null) return;
    void moveTo(items[from], position, moveItem(items, from, to));
  };

  const searching = search !== '';
  /** The global place shown in "#": the page's slice of the catalog, or the real place when searching. */
  const shownPosition = (item: ProductListItem, index: number) =>
    searching ? item.position : (pagination.page - 1) * pagination.pageSize + index + 1;
  const dragDisabled = searching || moving || loading;

  const goToCreate = () => navigate(`${basePath}/new`);
  const goToEdit = (id: number) => navigate(`${basePath}/${id}`);
  const isEmpty = !loading && !error && items.length === 0;
  const noSearch = search === '' && searchTerm === '';

  const createButton = (label: string) => (
    <Button variant="secondary" size="S" onClick={goToCreate}>
      {label}
    </Button>
  );

  const priceLabel = (item: ProductListItem) =>
    item.priceMin === item.priceMax
      ? formatCents(item.priceMin, uiLocale)
      : `${formatCents(item.priceMin, uiLocale)} – ${formatCents(item.priceMax, uiLocale)}`;

  const skuLabel = (item: ProductListItem) =>
    item.skus.length > 1 ? `${item.skus[0]} +${item.skus.length - 1}` : (item.skus[0] ?? '');

  const pageLinkProps = (target: number) => ({
    href: '#',
    onClick: (e: React.MouseEvent) => {
      e.preventDefault();
      setPage(target);
    },
  });

  return (
    <Flex direction="column" alignItems="stretch" gap={4}>
      <Flex justifyContent="space-between" alignItems="center" gap={4}>
        <Box style={{ flex: 1 }}>
          <SearchForm onSubmit={(e: FormEvent) => e.preventDefault()}>
            <Searchbar
              name="searchbar"
              value={searchTerm}
              onClear={() => {
                setSearchTerm('');
                setSearch('');
                setPage(1);
              }}
              onChange={(e: any) => setSearchTerm(e.target.value)}
              clearLabel={t('ecommerce.products.search.clear')}
              placeholder={t('ecommerce.products.search.placeholder')}
            >
              {t('ecommerce.products.search.label')}
            </Searchbar>
          </SearchForm>
        </Box>
        {createButton(t('ecommerce.products.create'))}
      </Flex>

      {moveTarget && (
        <MoveProductDialog
          name={moveTarget.name}
          position={moveTarget.position}
          total={catalogTotal}
          onCancel={() => setMoveTarget(null)}
          onMove={(position) => {
            const item = moveTarget;
            setMoveTarget(null);
            if (position !== item.position) void moveTo(item, position);
          }}
        />
      )}

      {error && <Typography textColor="danger600">{t('ecommerce.products.error')}</Typography>}

      {loading && items.length === 0 && !error && (
        <Flex justifyContent="center" padding={8}>
          <Loader />
        </Flex>
      )}

      {isEmpty && noSearch && (
        <Flex
          direction="column"
          alignItems="center"
          gap={3}
          padding={10}
          background="neutral0"
          shadow="tableShadow"
          hasRadius
        >
          <EmptyProducts />
          <Typography variant="omega" textColor="neutral600">
            {t('ecommerce.products.empty')}
          </Typography>
          <Button variant="secondary" onClick={goToCreate}>
            {t('ecommerce.products.createFirst')}
          </Button>
        </Flex>
      )}

      {isEmpty && !noSearch && (
        <Flex justifyContent="center" padding={8} background="neutral0" hasRadius>
          <Typography variant="omega" textColor="neutral600">
            {t('ecommerce.products.noResults')}
          </Typography>
        </Flex>
      )}

      {items.length > 0 && (
        <>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            modifiers={[restrictToVerticalAxis]}
            onDragEnd={onDragEnd}
          >
            <Table colCount={9} rowCount={items.length}>
              <Thead>
                <Tr>
                  <Th>
                    <VisuallyHidden>{t('ecommerce.products.table.drag')}</VisuallyHidden>
                  </Th>
                  <Th>
                    <Typography variant="sigma">
                      {t('ecommerce.products.table.position')}
                    </Typography>
                  </Th>
                  <Th>
                    <VisuallyHidden>{t('ecommerce.products.table.image')}</VisuallyHidden>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('ecommerce.products.table.name')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('ecommerce.products.table.sku')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('ecommerce.products.table.price')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('ecommerce.products.table.stock')}</Typography>
                  </Th>
                  <Th>
                    <Typography variant="sigma">{t('ecommerce.products.table.status')}</Typography>
                  </Th>
                  <Th>
                    <VisuallyHidden>{t('ecommerce.products.table.actions')}</VisuallyHidden>
                  </Th>
                </Tr>
              </Thead>
              <Tbody>
                <SortableContext
                  items={items.map((i) => i.id)}
                  strategy={verticalListSortingStrategy}
                >
                  {items.map((item, index) => (
                    <SortableProductRow
                      key={item.id}
                      id={item.id}
                      dimmed={loading || moving}
                      handle={{
                        disabled: dragDisabled,
                        label: formatMessage(
                          { id: getTranslation('ecommerce.products.order.handle') },
                          { name: item.name }
                        ),
                        disabledHint: t('ecommerce.products.order.searchDisabled'),
                      }}
                    >
                      <Td>
                        <Typography textColor="neutral600">{shownPosition(item, index)}</Typography>
                      </Td>
                      <Td>
                        {item.thumbnailUrl ? (
                          <img
                            src={item.thumbnailUrl}
                            alt=""
                            width={THUMBNAIL_SIZE}
                            height={THUMBNAIL_SIZE}
                            style={{ objectFit: 'cover', borderRadius: '4px', display: 'block' }}
                          />
                        ) : (
                          <Box
                            background="neutral150"
                            hasRadius
                            style={{ width: THUMBNAIL_SIZE, height: THUMBNAIL_SIZE }}
                          />
                        )}
                      </Td>
                      <Td>
                        <Typography textColor="neutral800">{item.name}</Typography>
                      </Td>
                      <Td>
                        <Typography textColor="neutral800">{skuLabel(item)}</Typography>
                      </Td>
                      <Td>
                        <Typography textColor="neutral800">{priceLabel(item)}</Typography>
                      </Td>
                      <Td>
                        <Flex gap={2}>
                          <Typography textColor="neutral800">{item.stockTotal}</Typography>
                          {item.hasNegativeStock && (
                            <ToneBadge variant="danger">
                              {t('ecommerce.products.negativeStock')}
                            </ToneBadge>
                          )}
                        </Flex>
                      </Td>
                      <Td>
                        {item.active ? (
                          <ToneBadge variant="success">
                            {t('ecommerce.products.status.active')}
                          </ToneBadge>
                        ) : (
                          <ToneBadge>{t('ecommerce.products.status.inactive')}</ToneBadge>
                        )}
                      </Td>
                      <Td>
                        <Flex justifyContent="flex-end" gap={1}>
                          <IconButton
                            label={t('ecommerce.products.order.moveAction')}
                            variant="ghost"
                            disabled={moving}
                            onClick={() => setMoveTarget(item)}
                          >
                            <ArrowsVertical />
                          </IconButton>
                          <Button variant="tertiary" size="S" onClick={() => goToEdit(item.id)}>
                            {t('ecommerce.products.edit')}
                          </Button>
                        </Flex>
                      </Td>
                    </SortableProductRow>
                  ))}
                </SortableContext>
              </Tbody>
            </Table>
          </DndContext>

          {pagination.pageCount > 1 && (
            <Flex justifyContent="flex-end">
              <Pagination activePage={pagination.page} pageCount={pagination.pageCount}>
                <PreviousLink {...pageLinkProps(Math.max(1, pagination.page - 1))}>
                  {t('ecommerce.products.pagination.previous')}
                </PreviousLink>
                {pageWindow(pagination.page, pagination.pageCount).map((p, i) =>
                  p === null ? (
                    <Dots key={`dots-${i}`} />
                  ) : (
                    <PageLink key={p} number={p} {...pageLinkProps(p)}>
                      {formatMessage(
                        { id: getTranslation('ecommerce.products.pagination.goTo') },
                        { page: p }
                      )}
                    </PageLink>
                  )
                )}
                <NextLink {...pageLinkProps(Math.min(pagination.pageCount, pagination.page + 1))}>
                  {t('ecommerce.products.pagination.next')}
                </NextLink>
              </Pagination>
            </Flex>
          )}
        </>
      )}
    </Flex>
  );
};

export { ProductListPage };
