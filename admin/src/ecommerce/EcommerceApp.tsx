import { Navigate, Route, Routes } from 'react-router-dom';
import { ErrorPage } from '../pages/ErrorPage';
import EcommerceLayout from './EcommerceLayout';
import { ProductListPage } from './pages/ProductListPage';
import { ProductEditPage } from './pages/ProductEditPage';
import { SettingsPage } from './pages/settings/SettingsPage';
import { EmailTemplateEditorPage } from './pages/settings/EmailTemplateEditorPage';
import { CustomerListPage } from './pages/customers/CustomerListPage';
import { CustomerDetailPage } from './pages/customers/CustomerDetailPage';
import { OrderListPage } from './pages/orders/OrderListPage';
import { OrderCreatePage } from './pages/orders/OrderCreatePage';
import { OrderDetailPage } from './pages/orders/OrderDetailPage';
import { PromotionListPage } from './pages/promotions/PromotionListPage';
import { PromotionEditPage } from './pages/promotions/PromotionEditPage';
import { CategoryListPage } from './pages/organization/CategoryListPage';
import { CategoryEditPage } from './pages/organization/CategoryEditPage';
import { CollectionListPage } from './pages/organization/CollectionListPage';
import { CollectionEditPage } from './pages/organization/CollectionEditPage';
import { TagsPage } from './pages/organization/TagsPage';
import { CttHandoverPage } from './pages/ctt/CttHandoverPage';

const EcommerceApp = () => (
  <EcommerceLayout>
    <Routes>
      <Route index element={<Navigate to="products" replace />} />
      <Route path="products" element={<ProductListPage />} />
      <Route path="products/new" element={<ProductEditPage />} />
      <Route path="products/:id" element={<ProductEditPage />} />
      <Route path="categories" element={<CategoryListPage />} />
      <Route path="categories/new" element={<CategoryEditPage />} />
      <Route path="categories/:id" element={<CategoryEditPage />} />
      <Route path="collections" element={<CollectionListPage />} />
      <Route path="collections/new" element={<CollectionEditPage />} />
      <Route path="collections/:id" element={<CollectionEditPage />} />
      <Route path="tags" element={<TagsPage />} />
      <Route path="orders" element={<OrderListPage />} />
      <Route path="orders/new" element={<OrderCreatePage />} />
      <Route path="orders/:id" element={<OrderDetailPage />} />
      <Route path="customers" element={<CustomerListPage />} />
      <Route path="customers/:id" element={<CustomerDetailPage />} />
      <Route path="ctt" element={<CttHandoverPage />} />
      <Route path="promotions" element={<PromotionListPage />} />
      <Route path="promotions/new" element={<PromotionEditPage />} />
      <Route path="promotions/:id" element={<PromotionEditPage />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="settings/:section" element={<SettingsPage />} />
      <Route path="settings/email-templates/:type/:locale" element={<EmailTemplateEditorPage />} />
      <Route path="*" element={<ErrorPage />} />
    </Routes>
  </EcommerceLayout>
);

export { EcommerceApp };
