import TabSelect from './TabSelect';
import { useTemplates } from './useTemplates';

type IntlMessage = { id: string; defaultMessage: string };

type Props = {
  name: string;
  value?: string | null;
  error?: string;
  intlLabel: IntlMessage;
  description?: IntlMessage;
  /** The "no template" option (first). */
  noneLabel: IntlMessage;
  onChange: (event: { target: { name: string; value: string; type: string } }) => void;
};

/** Template of a field (Page Attributes), named by its uid: the field shows only with it. */
const FieldTemplateSelect = ({ noneLabel, ...props }: Props) => {
  const templates = useTemplates();
  return (
    <TabSelect
      {...props}
      options={[
        { key: '__null_reset_value__', value: '', metadatas: { intlLabel: noneLabel } },
        ...templates.map((template) => ({
          key: template.uid,
          value: template.uid,
          // The builder formats option labels without values, so the text is prebuilt.
          metadatas: { intlLabel: { id: `littlebox-strapi-suite.template.${template.uid}`, defaultMessage: template.name } },
        })),
      ]}
    />
  );
};

export default FieldTemplateSelect;
