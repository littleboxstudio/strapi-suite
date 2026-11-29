import styled from 'styled-components';
import { Tooltip } from '@strapi/design-system';
import { Information } from '@strapi/icons';

/** The "i" next to a field label: hovering or focusing it shows `text` in Strapi's tooltip. */
const InfoButton = styled.button`
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: 0;
  background: none;
  cursor: help;
  color: ${({ theme }) => theme.colors.neutral500};

  svg {
    width: 1.2rem;
    height: 1.2rem;
  }

  &:hover,
  &:focus-visible {
    color: ${({ theme }) => theme.colors.neutral800};
  }
`;

const LabelHint = ({ text }: { text: string }) => (
  <Tooltip label={text}>
    <InfoButton type="button" aria-label={text}>
      <Information aria-hidden />
    </InfoButton>
  </Tooltip>
);

export { LabelHint };
