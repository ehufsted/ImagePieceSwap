function [ imTargetNew ] = paletteSwap( imSource,imTarget,methodNumber, colorspaceName )
%paletteSwap Apply 
%   Detailed explanation goes here

% if useLAB
%     im1 = rgb2lab(im1);
%     im2 = rgb2lab(im2);
% end

ims = imSource;
imt = imTarget;
imt2 = imt*0;

switch colorspaceName
    case 'lab'
        ims = lab2UnitLab(rgb2lab(ims));
        imt = lab2UnitLab(rgb2lab(imt));
    case 'hsv'
        ims = rgb2hsv(ims);
        imt = rgb2hsv(imt);
    otherwise
        0;
%         ims = ims;
%         imt = imt;
end
[ny, nx, nc] = size(imt);

% % special treatment for HSV: rotate the hue to align.
if strcmp(colorspaceName,'hsv')
    nBins = 100;
    bins = linspace(0,1,nBins);
    hs = reshape(ims(:,:,1),1,[]);
    ht = reshape(imt(:,:,1),1,[]);
    hs2 = hist(hs,bins);
    ht2 = hist(ht,bins);
    circcorr = ifft(fft(hs2).*conj(fft(ht2)));
    [~,iMax] = max(circcorr);
%     bins(iMax)
%     k = ht2*0;
%     for i=1:nBins
%         k(i) = sum(hs2.*circshift(ht2,[0 i-1]));
%     end
    imt(:,:,1) = mod(imt(:,:,1)+bins(iMax),1);
%     disp(bins(iMax))
end

switch methodNumber
    case 1 % match mean, std        
%         disp('match mean, std')
        for i=1:nc
            t = imt(:,:,i);
            s = ims(:,:,i);
            t = (t-mean(t(:)))/std(t(:))*std(s(:))+mean(s(:));
            imt2(:,:,i) = t;
        end
    case 2 % match histogram
        for i=1:nc
            t = imt(:,:,i);
            s = ims(:,:,i);
            p1 = reshape(t,[],1);
            [CX1,CY1] = mycdf(p1);
            p2 = reshape(s,[],1);
            [CX2,CY2] = mycdf(p2);
            p3 = interp1(CY2,CX2,interp1(CX1,CY1,p1));
            imt2(:,:,i) = reshape(p3,[ny nx]);
        end
    case 3 % match the discrete palettes, use a weighted sum of colors
        nCols = 8;
        nWts = 8; % for blending colors
        
        imt2 = imt;
%         imt2 = paletteSwap( ims,imt,1, 'rgb' ); % 1: mean shift. 2: histogram match
%         imt2 = paletteSwap( ims,imt,2, 'rgb' ); % 1: mean shift. 2: histogram match
        
        % find the discrete palettes
        imScale = 0.5;
        nPerDim = 20;
        [ cols,~ ] = chooseColorsVoronoi( ims, imScale, nPerDim, nCols, nPerDim );
        [ colt,~ ] = chooseColorsVoronoi( imt2, imScale, nPerDim, nCols, nPerDim );
        
        % match the palettes
        W = zeros(nCols);
        for i=1:nCols
            for j=1:nCols
                W(i,j) = (sum((cols(i,:)-colt(j,:)).^2));
            end
        end
        [assignment,~] = munkres(W);
        cols2 = cols;
        colt2 = colt(assignment,:);
        
        % create the weighted sum of colors
        [nxt,nyt,~] = size(imt2);
        imtDists = zeros(nxt,nyt,nCols);
        for i=1:nCols
            imtDists(:,:,i) = sqrt( (imt2(:,:,1)-colt2(i,1)).^2+...
                                 (imt2(:,:,2)-colt2(i,2)).^2+...
                                 (imt2(:,:,3)-colt2(i,3)).^2 );
        end
        [sortedColDist,sortedColInds] = sort(imtDists,3);

        
        nWts = min(nWts,nCols);
        dists = sqrt(W(sub2ind(size(W),1:nCols,assignment)));
        % distance scale for the weighted sum
        dScale = mean(dists(sortedColInds(:,:,1:nWts)),3)/4;

        if numel(dScale)==1
            ws = exp(-(sortedColDist(:,:,1:nWts)./dScale));
        else
            ws = exp(-(sortedColDist(:,:,1:nWts)./repmat(dScale,[1 1 nWts])));
        end
        sc = sum(ws,3);
        ws = ws./repmat(sc,[1 1 nWts]);
        
        % assemble the image
        imt2 = imt*0;
        for i=1:nWts
            imt2 = imt2+reshape(cols2(sortedColInds(:,:,i),:),size(imt)).*repmat(ws(:,:,i),[1 1 3]);
        end
        
    case 4
        disp('')
%         imt2 = imt;
    case 5
        disp('')
%         imt2 = imt;

end


switch colorspaceName
    case 'lab'
        imt2 = lab2rgb(unitLab2lab(imt2));
    case 'hsv'
        imt2 = hsv2rgb(imt2);
    otherwise
        imt2 = imt2;
end

imt2(imt2<0) = 0;
imt2(imt2>1) = 1;
imTargetNew = imt2;