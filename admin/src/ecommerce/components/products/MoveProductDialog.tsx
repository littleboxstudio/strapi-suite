import { useState, type FormEvent } from 'react';
import { useIntl } from 'react-intl';
import { Button, Dialog, Field, Flex, TextInput, Typography } from '@strapi/design-system';
import { getTranslation } from '../../../core/utils/getTranslation';
import { parseMovePosition } from '../../utils/productOrder';

type Props = {
  name: string;
  /** The product's current 1-based place. */
  position: number;
  /** How many products the catalog order has. */
  total: number;
  /** Called with a valid 1-based place. */
  onMove: (position: number) => void;
  onCancel: () => void;
};

/** "Move to position": asks for a place from 1 to `total` (works across pages and while searching). */
const MoveProductDialog = ({ name, position, total, onMove, onCancel }: Props) => {
  const { formatMessage } = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    formatMessage({ id: getTranslation(id) }, values);
  const [value, setValue] = useState(String(position));
  const [error, setError] = useState(false);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const target = parseMovePosition(value, total);
    if (target === null) {
      setError(true);
      return;
    }
    onMove(target);
  };

  return (
    <Dialog.Root open onOpenChange={(next: boolean) => !next && onCancel()}>
      <Dialog.Content>
        <Dialog.Header>{t('ecommerce.products.order.moveTitle', { name })}</Dialog.Header>
        <form onSubmit={submit}>
          <Dialog.Body>
            <Field.Root
              name="position"
              required
              error={error ? t('ecommerce.products.order.invalidPosition', { total }) : undefined}
              style={{ width: '100%' }}
            >
              <Field.Label>{t('ecommerce.products.order.positionLabel')}</Field.Label>
              <Flex gap={2} alignItems="center">
                <TextInput
                  inputMode="numeric"
                  autoFocus
                  value={value}
                  onChange={(e: any) => {
                    setValue(e.target.value);
                    setError(false);
                  }}
                  style={{ width: '6rem' }}
                />
                <Typography textColor="neutral600">
                  {t('ecommerce.products.order.ofTotal', { total })}
                </Typography>
              </Flex>
              <Field.Error />
            </Field.Root>
          </Dialog.Body>
          <Dialog.Footer>
            <Flex style={{ width: '100%', gap: '10px' }}>
              <Button fullWidth variant="tertiary" type="button" onClick={onCancel}>
                {t('ecommerce.products.order.cancel')}
              </Button>
              <Button fullWidth variant="secondary" type="submit">
                {t('ecommerce.products.order.move')}
              </Button>
            </Flex>
          </Dialog.Footer>
        </form>
      </Dialog.Content>
    </Dialog.Root>
  );
};

export { MoveProductDialog };
