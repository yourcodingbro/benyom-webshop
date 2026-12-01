import { EditViewOnlyField as EditViewOnlyField_607c33889f271eb41d8ba37cb71a55a8 } from '@/components/admin/EditViewOnlyField'
import { ProductSlugField as ProductSlugField_5f7672852e15c93e577eda58e816d5d4 } from '@/components/admin/ProductSlugField'
import { ProductImagesField as ProductImagesField_c87a82a25834c9a224a3f99bb8bcd5dd } from '@/components/admin/ProductImagesField'
import { InventoryPanel as InventoryPanel_bb951f5a8095b3121677a2e5989cbb02 } from '@/components/admin/InventoryPanel'
import { OrderActions as OrderActions_bd9a3eb0969675b027902d6a22a18ee7 } from '@/components/admin/OrderActions'
import { EmailPreview as EmailPreview_26ff0c3c8c64756354667624f7216f27 } from '@/components/admin/EmailPreview'
import { AdminAccountActions as AdminAccountActions_d4c1a39377ab97ab5ac19fd57fa55511 } from '@/components/admin/AdminAccountActions'
import { InviteAdminForm as InviteAdminForm_c52446367466bfc4359a86ca37f98bd2 } from '@/components/admin/InviteAdminForm'
import { ImportJobView as ImportJobView_4f1ad6bb832dcbaf806c98b3ccc371fc } from '@/components/admin/ImportJobView'
import { FaqManager as FaqManager_d2dd1e6a67ffe3e5e0e7b8be5048b93a } from '@/components/admin/FaqManager'
import { OrderedNav as OrderedNav_f0cd2a7f98979214735494ecc7ac5497 } from '@/components/admin/OrderedNav'
import { MustChangePasswordGate as MustChangePasswordGate_daf2dde71dcc88e9704b93b54ab0a1d6 } from '@/components/admin/MustChangePasswordGate'
import { ClickableListRows as ClickableListRows_23417c0427e9960134bf65079a873f1e } from '@/components/admin/ClickableListRows'
import { AdminLoginView as AdminLoginView_06cbb52549f30d042ac86e71b4846f12 } from '@/components/admin/AdminLoginView'
import { ChangePasswordView as ChangePasswordView_1df2e6e12fd92054767cf0e411cb1120 } from '@/components/admin/ChangePasswordView'
import { CollectionCards as CollectionCards_f9c02e79a4aed9a3924487c0cd4cafb1 } from '@payloadcms/next/rsc'
import { S3ClientUploadHandler as S3ClientUploadHandler_f97aa6c64367fa259c5bc0567239ef24 } from '@payloadcms/storage-s3/client'

/** @type import('payload').ImportMap */
export const importMap = {
  "@/components/admin/EditViewOnlyField#EditViewOnlyField": EditViewOnlyField_607c33889f271eb41d8ba37cb71a55a8,
  "@/components/admin/ProductSlugField#ProductSlugField": ProductSlugField_5f7672852e15c93e577eda58e816d5d4,
  "@/components/admin/ProductImagesField#ProductImagesField": ProductImagesField_c87a82a25834c9a224a3f99bb8bcd5dd,
  "@/components/admin/InventoryPanel#InventoryPanel": InventoryPanel_bb951f5a8095b3121677a2e5989cbb02,
  "@/components/admin/OrderActions#OrderActions": OrderActions_bd9a3eb0969675b027902d6a22a18ee7,
  "@/components/admin/EmailPreview#EmailPreview": EmailPreview_26ff0c3c8c64756354667624f7216f27,
  "@/components/admin/AdminAccountActions#AdminAccountActions": AdminAccountActions_d4c1a39377ab97ab5ac19fd57fa55511,
  "@/components/admin/InviteAdminForm#InviteAdminForm": InviteAdminForm_c52446367466bfc4359a86ca37f98bd2,
  "@/components/admin/ImportJobView#ImportJobView": ImportJobView_4f1ad6bb832dcbaf806c98b3ccc371fc,
  "@/components/admin/FaqManager#FaqManager": FaqManager_d2dd1e6a67ffe3e5e0e7b8be5048b93a,
  "@/components/admin/OrderedNav#OrderedNav": OrderedNav_f0cd2a7f98979214735494ecc7ac5497,
  "@/components/admin/MustChangePasswordGate#MustChangePasswordGate": MustChangePasswordGate_daf2dde71dcc88e9704b93b54ab0a1d6,
  "@/components/admin/ClickableListRows#ClickableListRows": ClickableListRows_23417c0427e9960134bf65079a873f1e,
  "@/components/admin/AdminLoginView#AdminLoginView": AdminLoginView_06cbb52549f30d042ac86e71b4846f12,
  "@/components/admin/ChangePasswordView#ChangePasswordView": ChangePasswordView_1df2e6e12fd92054767cf0e411cb1120,
  "@payloadcms/next/rsc#CollectionCards": CollectionCards_f9c02e79a4aed9a3924487c0cd4cafb1,
  "@payloadcms/storage-s3/client#S3ClientUploadHandler": S3ClientUploadHandler_f97aa6c64367fa259c5bc0567239ef24
}
