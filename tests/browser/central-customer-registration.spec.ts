import {test,expect,type Locator} from '@playwright/test';

async function enter(locator:Locator,value:string){
  // Deliver a native input event to the real React form in this isolated fixture.
  await locator.evaluate((node,text)=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(node,text);
    node.dispatchEvent(new Event('input',{bubbles:true}));
  },value);
}

test('customer registration defaults unmarked and only an explicitly checked box sends the marker',async({page})=>{
  const root='/tests/browser/fixtures/central-customer-registration.html';
  await page.route('**/api/admin/organization-management/name-availability?**',route=>route.fulfill({json:{ok:true,available:true}}));
  await page.route('**/api/admin/organization-management/candidates?**',route=>route.fulfill({json:{ok:true,users:[{id:2,name:'Pessoa fictícia',email:'pessoa@example.test'}]}}));
  await page.setViewportSize({width:390,height:844});
  await page.goto(root);
  const customer=page.getByRole('checkbox',{name:'Marcar como cliente da Maõno'});
  await expect(customer).not.toBeChecked();
  await enter(page.getByLabel('Nome',{exact:true}),'Organização fictícia');
  await enter(page.getByRole('combobox',{name:'E-mail do responsável'}),'pessoa@example.test');
  await expect(page.getByText('Usuário ativo confirmado.')).toHaveCount(1);
  await page.getByRole('checkbox',{name:'Confirmo o cadastro e o vínculo de proprietário.'}).click();
  const create=page.getByRole('button',{name:'Criar organização'});
  const result=page.getByTestId('central-registration-payload');
  await create.click();
  await expect(result).toContainText('"ownerEmail":"pessoa@example.test"');
  await expect(result).not.toContainText('centralCustomer');
  await customer.click();
  await expect(customer).toBeChecked();
  await create.click();
  await expect(result).toContainText('"centralCustomer":true');
});
